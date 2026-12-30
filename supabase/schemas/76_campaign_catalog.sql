-- Find candidate IDs before projecting the public catalog's expensive fields.
create index publications_campaigns on sciscape_private.publications (accepted_at desc, id desc)
where accepted_at is not null and (
  metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
  or metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
);

create function sciscape_worker_v1.campaign_catalog(
  p_kind text,
  p_limit integer,
  p_targets text[] default '{}',
  p_before_at timestamptz default null,
  p_before_id text default null,
  p_field text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  with target_ids as materialized (
    select distinct substr(t, 12) as id
      from unnest(coalesce(p_targets[1:24], '{}'::text[])) t
     where t like 'sci:sha256:%'
  ),
  -- Papers and workflows on a canonical campaign include direct citations to
  -- its editor-linked equivalents while preserving which digest was cited.
  expanded_targets as materialized (
    select id as target_id, id as requested_id from target_ids
    union
    select eq.alias_id as target_id, t.id as requested_id
      from target_ids t
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = t.id
     where p_kind in ('papers', 'workflows')
  ),
  paper_matches as materialized (
    select e.source_id,
           array_agg(distinct 'sci:sha256:' || et.requested_id order by 'sci:sha256:' || et.requested_id) as targets,
           array_agg(distinct e.target_id order by e.target_id) as cited_targets
      from sciscape_private.citation_edges e
      join expanded_targets et on et.target_id = e.target_id
     where (p_kind = 'papers' and e.source_is_paper)
        or (p_kind = 'workflows' and e.source_is_workflow and not e.source_is_campaign)
     group by e.source_id
  ),
  branch_matches as materialized (
    select ecp.child_id as source_id,
           array_agg(distinct 'sci:sha256:' || ecp.parent_id order by 'sci:sha256:' || ecp.parent_id) as targets
      from sciscape_private.effective_campaign_parents ecp
      join target_ids t on t.id = ecp.parent_id
     where p_kind = 'branches'
     group by ecp.child_id
  ),
  field_members as materialized (
    select campaign_id from sciscape_private.effective_campaign_fields
     where p_field is not null and p_kind in ('roots', 'featured') and field_slug = p_field
  ),
  candidates as materialized (
    -- Roots (optionally scoped to a field) and featured canonical campaigns.
    select cc.id, null::text[] as targets, null::text[] as cited_targets
      from sciscape_private.campaign_canonical cc
     where p_kind in ('roots', 'featured')
       and cc.is_canonical
       and (p_before_at is null or (cc.accepted_at, cc.id) < (p_before_at, p_before_id))
       and (p_field is null or exists (
         select 1 from field_members fm where fm.campaign_id = cc.id
       ))
       and (p_kind <> 'roots' or (
         case
           when p_field is null then not exists (
             select 1 from sciscape_private.effective_campaign_parents ecp
              where ecp.child_id = cc.id
           )
           else not exists (
             select 1 from sciscape_private.effective_campaign_parents ecp
             join field_members fm on fm.campaign_id = ecp.parent_id
              where ecp.child_id = cc.id
           )
         end
       ))
    union all
    select p.id, bm.targets, null::text[] as cited_targets
      from branch_matches bm
      join sciscape_private.publications p on p.id = bm.source_id
     where p.accepted_at is not null
       and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
    union all
    select p.id, pm.targets, pm.cited_targets
      from paper_matches pm
      join sciscape_private.publications p on p.id = pm.source_id
     where p.accepted_at is not null
       and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
       and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
       and (p_kind <> 'papers' or not sciscape_private.is_workflow_categories(p.metadata -> 'categories'))
       and (p_kind <> 'workflows' or sciscape_private.is_workflow_categories(p.metadata -> 'categories'))
  ),
  ranked as materialized (
    select v.id, v.activity_at, c.targets, c.cited_targets, v.vote_score
      from candidates c
      cross join lateral (
        select p.id, p.vote_score,
               case when p_kind = 'branches' then p.campaign_activity_at else p.accepted_at end as activity_at
          from sciscape_catalog_v1.publications p
         where p.id = c.id
           and (p_kind = 'papers' or not p.revoked)
           and (p_kind <> 'featured' or p.citing_papers >= 10)
         limit 1
      ) v
  ),
  single_list as (
    select id, activity_at, targets, cited_targets from ranked where p_kind <> 'branches'
     order by case when p_kind = 'workflows' then vote_score else 0 end desc, activity_at desc, id desc
     limit greatest(0, least(p_limit, 51))
  ),
  branch_edges as (
    select r.id, r.activity_at, t.target,
           row_number() over (partition by t.target order by r.activity_at desc, r.id desc) as position
      from ranked r cross join lateral unnest(r.targets) t(target)
     where p_kind = 'branches'
  ),
  selected as materialized (
    select id, activity_at, targets, cited_targets from single_list
    union all
    select id, activity_at, array_agg(target order by target), null::text[] as cited_targets
      from branch_edges
     where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
     group by id, activity_at
  )
  select jsonb_build_object(
           'id', p.id, 'public_key', p.public_key, 'title', p.title, 'abstract', p.abstract,
           'categories', p.categories, 'keywords', p.keywords, 'display', p.display,
           'accepted_at', p.accepted_at, 'proven_at', p.proven_at,
           'admission_accounts', p.admission_accounts, 'current_accounts', p.current_accounts,
           'publisher_names', p.publisher_names, 'revoked', p.revoked, 'descriptors', p.descriptors,
           'citing_publications', p.citing_publications, 'upvotes', p.upvotes, 'downvotes', p.downvotes,
           'vote_score', p.vote_score, 'citing_papers', p.citing_papers, 'campaign_activity_at', p.campaign_activity_at
         )
         || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
         || case when r.cited_targets is null then '{}'::jsonb else jsonb_build_object('cited_targets', r.cited_targets) end
    from selected r
    cross join lateral (
      select p.id, p.public_key, p.title, p.abstract, p.categories, p.keywords, p.display,
             p.accepted_at, p.proven_at, p.admission_accounts, p.current_accounts, p.publisher_names,
             p.revoked, p.descriptors, p.citing_publications, p.upvotes, p.downvotes,
             p.vote_score, p.citing_papers, p.campaign_activity_at
        from sciscape_catalog_v1.publications p
       where p.id = r.id
       limit 1
    ) p
   order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

-- Read recent citations to visible charters, then propagate distinct papers up the graph.
create function sciscape_worker_v1.campaign_directory_page(
  p_limit integer,
  p_as_of timestamptz default null,
  p_field text default null,
  p_before_count bigint default null,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_rows jsonb;
begin
  if v_as_of < now() - interval '1 hour' or v_as_of > now() + interval '1 minute' then
    raise exception using errcode = '22023', message = 'campaign activity cutoff out of range';
  end if;

  with recursive canonical as materialized (
    select id, canonical_id, is_canonical, accepted_at
      from sciscape_private.campaign_canonical
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), citing(campaign_id, paper_id) as (
    -- The partial target/time index skips citations to unrelated papers.
    select cc.canonical_id, e.source_id
      from canonical cc
      cross join lateral (
        select e.source_id from sciscape_private.citation_edges e
         where e.target_id = cc.id and e.source_is_paper
           and e.source_accepted_at > v_as_of - interval '24 hours' and e.source_accepted_at <= v_as_of
        offset 0
      ) e
    union
    select p.parent_id, c.paper_id
      from citing c join parents p on p.child_id = c.campaign_id
  ), counts as (
    select campaign_id, count(*) as papers_24h from citing group by campaign_id
  ), field_members as materialized (
    select campaign_id from sciscape_private.effective_campaign_fields
     where p_field is not null and field_slug = p_field
  ), roots as (
    select cc.id, cc.accepted_at, coalesce(c.papers_24h, 0) as papers_24h
      from canonical cc
      left join counts c on c.campaign_id = cc.id
     where cc.is_canonical and cc.accepted_at <= v_as_of
       and (p_field is null or exists (select 1 from field_members f where f.campaign_id = cc.id))
       and not exists (
         select 1 from parents p where p.child_id = cc.id
           and (p_field is null or exists (select 1 from field_members f where f.campaign_id = p.parent_id))
       )
  ), page as materialized (
    select * from roots r
     where p_before_at is null or (r.papers_24h, r.accepted_at, r.id) < (p_before_count, p_before_at, p_before_id)
     order by r.papers_24h desc, r.accepted_at desc, r.id desc
     limit greatest(0, least(p_limit, 51))
  )
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('papers_24h', r.papers_24h)
                            order by r.papers_24h desc, r.accepted_at desc, r.id desc), '[]'::jsonb)
    into v_rows
    from page r
    cross join lateral (
      select id, accepted_at, title, abstract, public_key, admission_accounts, current_accounts, publisher_names, proven_at
        from sciscape_catalog_v1.publications where id = r.id limit 1
    ) p;

  return jsonb_build_object('as_of', v_as_of, 'rows', v_rows);
end
$$;

-- Return the same bounded breadth-first tree as repeated branch lookups, using
-- one snapshot and computing effective parents once. The extra sibling and
-- frontier checks retain the directory's partial-tree marker.
create function sciscape_worker_v1.campaign_tree(p_roots text[], p_levels integer default 4)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), seed as (
    select array(select id from unnest(p_roots) id where id is not null limit 24) collate "C" as roots
  ), walk(depth, frontier, seen, links, partial) as (
    select 0, roots, roots, '[]'::jsonb, coalesce(cardinality(p_roots), 0) > 24
    from seed
    union all
    select w.depth + 1, next.frontier, w.seen || next.frontier, next.links,
           w.partial or cardinality(w.frontier) > 24 or next.trimmed
    from walk w
    cross join lateral (
      with matches as materialized (
        select child_id, parent_id from parents where parent_id = any(w.frontier[1:24])
      ), children as materialized (
        select p.id, p.campaign_activity_at as activity_at
        from (select distinct child_id from matches) c
        cross join lateral (
          select id, campaign_activity_at from sciscape_catalog_v1.publications
           where id = c.child_id and not revoked limit 1
        ) p
      ), ranked as (
        select c.id, c.activity_at, m.parent_id,
               row_number() over (partition by m.parent_id order by c.activity_at desc, c.id desc) as position,
               case when cardinality(w.frontier) = 1 then 48 else 12 end as cap
        from matches m join children c on c.id = m.child_id
      ), grouped as (
        select id, activity_at,
               array_agg('sci:sha256:' || parent_id order by parent_id) filter (where position <= cap) as targets,
               bool_or(position > cap) as trimmed
        from ranked group by id, activity_at
      )
      select coalesce(array_agg(id order by activity_at desc, id desc)
               filter (where targets is not null and id <> all(w.seen)), '{}') as frontier,
             coalesce(jsonb_agg(jsonb_build_object('id', id, 'targets', targets) order by activity_at desc, id desc)
               filter (where targets is not null), '[]'::jsonb) as links,
             coalesce(bool_or(trimmed), false) as trimmed
      from grouped
    ) next
    where w.depth < greatest(0, least(p_levels, 4)) and cardinality(w.frontier) > 0
  ), links as materialized (
    select w.depth, n.ordinality, n.link
    from walk w cross join lateral jsonb_array_elements(w.links) with ordinality n(link, ordinality)
  ), display as materialized (
    select p.* from (select distinct link ->> 'id' as id from links) c
    cross join lateral (
      select id, title, abstract, public_key, admission_accounts, current_accounts, publisher_names, proven_at
      from sciscape_catalog_v1.publications where id = c.id limit 1
    ) p
  )
  select jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(to_jsonb(d) || jsonb_build_object('targets', l.link -> 'targets')
                 order by l.depth, l.ordinality), '[]'::jsonb)
               from links l join display d on d.id = l.link ->> 'id'),
    'partial', (select partial or cardinality(frontier) > 0 from walk order by depth desc limit 1)
  )
$$;

-- Take a bounded, ordered slice per charter. Each (target, source) pair is
-- unique, so a paper beyond that slice already has a full page ahead of it.
create function sciscape_worker_v1.campaign_branch_papers(
  p_id text,
  p_limit integer,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_charters text[] := sciscape_private.campaign_branch_charters(p_id);
  v_limit integer := greatest(0, least(p_limit, 51));
begin
  if v_charters is null then
    return null;
  end if;

  return (
    with selected as materialized (
      select recent.id, max(recent.accepted_at) as accepted_at
        from unnest(v_charters) as charter(id)
        cross join lateral (
          select e.source_id as id, e.source_accepted_at as accepted_at
            from sciscape_private.citation_edges e
           where e.target_id = charter.id
             and e.source_is_paper
             and (p_before_at is null or (e.source_accepted_at, e.source_id) < (p_before_at, p_before_id))
           order by e.source_accepted_at desc, e.source_id desc
           limit v_limit
        ) recent
       group by recent.id
       order by accepted_at desc, recent.id desc
       limit v_limit
    )
    select jsonb_build_object('papers', coalesce(
      jsonb_agg(jsonb_build_object(
        'id', p.id, 'public_key', p.public_key, 'title', p.title, 'abstract', p.abstract,
        'categories', p.categories, 'keywords', p.keywords, 'display', p.display,
        'accepted_at', p.accepted_at, 'proven_at', p.proven_at,
        'admission_accounts', p.admission_accounts, 'current_accounts', p.current_accounts,
        'publisher_names', p.publisher_names, 'revoked', p.revoked, 'descriptors', p.descriptors,
        'citing_publications', p.citing_publications, 'upvotes', p.upvotes, 'downvotes', p.downvotes
      ) order by s.accepted_at desc, s.id desc), '[]'::jsonb))
      from selected s
      cross join lateral (
        select p.id, p.public_key, p.title, p.abstract, p.categories, p.keywords, p.display,
               p.accepted_at, p.proven_at, p.admission_accounts, p.current_accounts, p.publisher_names,
               p.revoked, p.descriptors, p.citing_publications, p.upvotes, p.downvotes
          from sciscape_catalog_v1.publications p
         where p.id = s.id
         limit 1
      ) p
  );
end
$$;

-- Papers that a campaign charter cites, at the first position its sci.json lists
-- them. Edges exist only for visible charters, and targets must be visible
-- research papers. A "supersedes" citation records history, not membership.
create view sciscape_private.campaign_cited_papers as
select e.source_id as charter_id,
       e.target_id as paper_id,
       v.accepted_at,
       min(c.position) as position
  from sciscape_private.citation_edges e
  join sciscape_private.citations c
    on c.source_id = e.source_id and c.target_key = 'sci:sha256:' || e.target_id
  join sciscape_private.visible_catalog v on v.id = e.target_id
  join sciscape_private.publications p on p.id = e.target_id
 where e.source_is_campaign
   and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
   and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
   and not coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
   and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
   and not sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
 group by e.source_id, e.target_id, v.accepted_at
having not bool_or(coalesce('supersedes' = any(c.relations), false));

-- The campaign page feed: papers that cite a charter in the branch (contributed)
-- and papers a charter cites (included), newest by admission. Each charter
-- contributes a bounded slice per kind, as in campaign_branch_papers.
create function sciscape_worker_v1.campaign_member_papers(
  p_id text,
  p_limit integer,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_charters text[] := sciscape_private.campaign_branch_charters(p_id);
  v_limit integer := greatest(0, least(p_limit, 51));
begin
  if v_charters is null then
    return null;
  end if;

  return (
    with members as materialized (
      select recent.id, recent.accepted_at, charter.id as charter_id, false as included
        from unnest(v_charters) as charter(id)
        cross join lateral (
          select e.source_id as id, e.source_accepted_at as accepted_at
            from sciscape_private.citation_edges e
           where e.target_id = charter.id
             and e.source_is_paper
             and (p_before_at is null or (e.source_accepted_at, e.source_id) < (p_before_at, p_before_id))
           order by e.source_accepted_at desc, e.source_id desc
           limit v_limit
        ) recent
      union all
      select cited.id, cited.accepted_at, charter.id, true
        from unnest(v_charters) as charter(id)
        cross join lateral (
          select cp.paper_id as id, cp.accepted_at
            from sciscape_private.campaign_cited_papers cp
           where cp.charter_id = charter.id
             and (p_before_at is null or (cp.accepted_at, cp.paper_id) < (p_before_at, p_before_id))
           order by cp.accepted_at desc, cp.paper_id desc
           limit v_limit
        ) cited
    ), selected as materialized (
      select m.id, max(m.accepted_at) as accepted_at,
             coalesce(array_agg(distinct coalesce(cc.canonical_id, m.charter_id) order by coalesce(cc.canonical_id, m.charter_id))
                        filter (where m.included), '{}') as included_by,
             coalesce(array_agg(distinct coalesce(cc.canonical_id, m.charter_id) order by coalesce(cc.canonical_id, m.charter_id))
                        filter (where not m.included), '{}') as contributes_to
        from members m
        left join sciscape_private.campaign_canonical cc on cc.id = m.charter_id
       group by m.id
       order by accepted_at desc, m.id desc
       limit v_limit
    )
    select jsonb_build_object('papers', coalesce(
      jsonb_agg(jsonb_build_object(
        'id', p.id, 'public_key', p.public_key, 'title', p.title, 'abstract', p.abstract,
        'categories', p.categories, 'keywords', p.keywords, 'display', p.display,
        'accepted_at', p.accepted_at, 'proven_at', p.proven_at,
        'admission_accounts', p.admission_accounts, 'current_accounts', p.current_accounts,
        'publisher_names', p.publisher_names, 'revoked', p.revoked, 'descriptors', p.descriptors,
        'citing_publications', p.citing_publications, 'upvotes', p.upvotes, 'downvotes', p.downvotes,
        'included_by', s.included_by, 'contributes_to', s.contributes_to
      ) order by s.accepted_at desc, s.id desc), '[]'::jsonb))
      from selected s
      cross join lateral (
        select p.id, p.public_key, p.title, p.abstract, p.categories, p.keywords, p.display,
               p.accepted_at, p.proven_at, p.admission_accounts, p.current_accounts, p.publisher_names,
               p.revoked, p.descriptors, p.citing_publications, p.upvotes, p.downvotes
          from sciscape_catalog_v1.publications p
         where p.id = s.id
         limit 1
      ) p
  );
end
$$;

-- Branch member counts and short paper lists for the campaign page map: the
-- campaign and the immediate subcampaigns the map draws. Included papers keep
-- the order the charter's sci.json cites them; contributed papers are newest first.
create function sciscape_worker_v1.campaign_member_previews(p_id text, p_per_kind integer default 6)
returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_charters text[] := sciscape_private.campaign_branch_charters(p_id);
  v_canonical text;
  v_per_kind integer := greatest(0, least(coalesce(p_per_kind, 6), 12));
begin
  if v_charters is null then
    return null;
  end if;
  select cc.canonical_id into v_canonical from sciscape_private.campaign_canonical cc where cc.id = p_id;

  return (
    with nodes as materialized (
      select (v_canonical collate "C") as campaign_id, true as is_root
      union all
      select child.id, false
        from (
          select c.id
            from sciscape_private.effective_campaign_parents ecp
            cross join lateral (
              select p.id, p.campaign_activity_at from sciscape_catalog_v1.publications p
               where p.id = ecp.child_id and not p.revoked limit 1
            ) c
           where ecp.parent_id = v_canonical
           order by c.campaign_activity_at desc, c.id desc
           limit 48
        ) child
    ), node_charters as materialized (
      select n.campaign_id, n.campaign_id as charter_id, n.is_root from nodes n
      union
      select n.campaign_id, eq.alias_id, n.is_root
        from nodes n join sciscape_private.campaign_equivalents eq on eq.canonical_id = n.campaign_id
    ), included_all as materialized (
      -- The canonical charter's own order comes first, then editor-linked equivalents.
      select nc.campaign_id, cp.paper_id as id,
             min(array[(nc.charter_id <> nc.campaign_id)::integer, cp.position]) as rank
        from node_charters nc
        join sciscape_private.campaign_cited_papers cp on cp.charter_id = nc.charter_id
       group by nc.campaign_id, cp.paper_id
    ), contributed_all as materialized (
      select nc.campaign_id, e.source_id as id, max(e.source_accepted_at) as accepted_at
        from node_charters nc
        join sciscape_private.citation_edges e on e.target_id = nc.charter_id and e.source_is_paper
       group by nc.campaign_id, e.source_id
    ), picks as materialized (
      select i.campaign_id, i.id, 'included' as membership, i.n
        from (
          select campaign_id, id, row_number() over (partition by campaign_id order by rank, id) as n
            from included_all
        ) i
        join nodes n on n.campaign_id = i.campaign_id
       where i.n <= case when n.is_root then v_per_kind else least(v_per_kind, 2) end
      union all
      select c.campaign_id, c.id, 'contributed', c.n
        from (
          select campaign_id, id, row_number() over (partition by campaign_id order by accepted_at desc, id desc) as n
            from contributed_all
        ) c
        join nodes n on n.campaign_id = c.campaign_id
       where c.n <= case when n.is_root then v_per_kind else least(v_per_kind, 2) end
    ), cards as materialized (
      select k.campaign_id, k.membership, k.n,
             jsonb_build_object(
               'id', p.id, 'title', p.title, 'abstract', left(p.abstract, 600), 'public_key', p.public_key,
               'admission_accounts', p.admission_accounts, 'current_accounts', p.current_accounts,
               'publisher_names', p.publisher_names, 'proven_at', p.proven_at, 'revoked', p.revoked,
               'display', p.display, 'descriptors', p.descriptors, 'membership', k.membership
             ) as card
        from picks k
        cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = k.id limit 1) p
    ), branch_included as (
      select distinct cp.paper_id as id
        from unnest(v_charters) as charter(id)
        join sciscape_private.campaign_cited_papers cp on cp.charter_id = charter.id
    ), branch_contributed as (
      select distinct e.source_id as id
        from unnest(v_charters) as charter(id)
        join sciscape_private.citation_edges e on e.target_id = charter.id and e.source_is_paper
    )
    select jsonb_build_object(
      'counts', jsonb_build_object(
        'included', (select count(*) from branch_included),
        'contributed', (select count(*) from branch_contributed),
        'total', (select count(*) from (select id from branch_included union select id from branch_contributed) u)
      ),
      'groups', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'campaign_id', n.campaign_id,
                 'included', (select count(*) from included_all i where i.campaign_id = n.campaign_id),
                 'contributed', (select count(*) from contributed_all c where c.campaign_id = n.campaign_id),
                 'total', (select count(*) from (
                    select id from included_all i where i.campaign_id = n.campaign_id
                    union
                    select id from contributed_all c where c.campaign_id = n.campaign_id) u),
                 'papers', coalesce((
                    select jsonb_agg(c.card order by c.membership desc, c.n)
                      from cards c where c.campaign_id = n.campaign_id), '[]'::jsonb)
               ) order by n.is_root desc, n.campaign_id)
          from nodes n
      ), '[]'::jsonb)
    )
  );
end
$$;

-- Count each paper once per field, even if both sources match it.
create function sciscape_private.campaign_field_paper_counts()
returns jsonb
language sql stable set search_path = ''
as $$
  with field_placements as materialized (
    select campaign_id, field_slug
      from sciscape_private.effective_campaign_fields
  ),
  field_charters as (
    select field_slug, campaign_id as id from field_placements
    union
    select p.field_slug, eq.alias_id
      from field_placements p
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = p.campaign_id
  ),
  field_campaign_papers as (
    select fc.field_slug, e.source_id as paper_id
      from field_charters fc
      join sciscape_private.citation_edges e on e.target_id = fc.id
     where not e.source_is_campaign
  ),
  field_subject_keys as (
    select s.field_slug, array_agg(distinct s.scheme || ':' || s.code_pattern) as keys
      from sciscape_private.campaign_field_subjects s
     group by s.field_slug
  ),
  field_subject_candidates as materialized (
    select fsk.field_slug, p.id as paper_id, p.metadata -> 'categories' as categories
      from field_subject_keys fsk
      join sciscape_private.publications p
        on sciscape_private.category_match_keys(p.metadata -> 'categories') && fsk.keys
      join sciscape_private.visible_catalog v on v.id = p.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
  ),
  subject_categories as materialized (
    select distinct categories from field_subject_candidates
  ),
  matched_categories as materialized (
    select c.categories, m.field_slug
      from subject_categories c
      cross join lateral (
        select distinct sm.field_slug
          from sciscape_private.campaign_subject_matches(c.categories) sm
      ) m
  ),
  field_subject_papers as (
    select c.field_slug, c.paper_id
      from field_subject_candidates c
      join matched_categories m using (categories, field_slug)
  ),
  field_papers as (
    select field_slug, count(*) as paper_count
      from (
        select field_slug, paper_id from field_campaign_papers
        union
        select field_slug, paper_id from field_subject_papers
      ) u
     group by field_slug

  )
  select coalesce(jsonb_object_agg(field_slug, paper_count), '{}'::jsonb) from field_papers
$$;

-- Keep field configuration and campaign placement live. Only the expensive
-- per-field paper totals come from the background snapshot.
create function sciscape_private.campaign_field_summary(p_paper_counts jsonb)
returns jsonb
language sql stable set search_path = ''
as $$
  with field_campaign_counts as (
    select field_slug, count(*) as campaign_count,
           count(*) filter (where search_approved) as approved_campaign_count
      from sciscape_private.effective_campaign_fields
     group by field_slug
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'slug', f.slug,
      'name', f.name,
      'description', f.description,
      'display_order', f.display_order,
      'subjects', coalesce((
        select jsonb_agg(jsonb_build_object('scheme', s.scheme, 'code_pattern', s.code_pattern)
                         order by s.scheme, s.code_pattern)
          from sciscape_private.campaign_field_subjects s
         where s.field_slug = f.slug
      ), '[]'::jsonb),
      'campaign_count', coalesce(fcc.campaign_count, 0),
      'approved_campaign_count', coalesce(fcc.approved_campaign_count, 0),
      'paper_count', coalesce((p_paper_counts ->> f.slug)::bigint, 0)
    ) order by f.display_order, f.slug
  ), '[]'::jsonb)
  from sciscape_private.campaign_fields f
  left join field_campaign_counts fcc on fcc.field_slug = f.slug
$$;

-- Catalog changes and field-only edits can each invalidate this snapshot.
create table sciscape_private.campaign_field_totals_cache (
  singleton boolean primary key default true check (singleton),
  paper_counts jsonb not null default '{}'::jsonb,
  updated_at timestamptz
);
comment on table sciscape_private.campaign_field_totals_cache is
  'Derived field totals, keyed by field slug. Rebuilt after restore.';
insert into sciscape_private.campaign_field_totals_cache (singleton) values (true);

create function sciscape_private.invalidate_campaign_field_totals()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('campaign_fields', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();
create trigger campaign_field_totals_changed
  after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.invalidate_campaign_field_totals();

create function sciscape_private.refresh_campaign_field_totals()
returns boolean
language plpgsql security definer set search_path = ''
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.campaign_field_totals_cache%rowtype;
  v_paper_counts jsonb;
  v_started timestamptz;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:campaign_field_totals', 0)) then
    return false;
  end if;

  select * into strict v_cache from sciscape_private.campaign_field_totals_cache where singleton;
  if v_cache.updated_at > clock_timestamp() - interval '5 minutes'
     or (v_cache.updated_at is not null and not exists (
       select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields'
     )) then
    return false;
  end if;

  v_started := clock_timestamp();
  -- Consume only the changes visible to the count, in the same statement.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields'
  )
  select sciscape_private.campaign_field_paper_counts() into v_paper_counts;

  update sciscape_private.campaign_field_totals_cache
     set paper_counts = v_paper_counts, updated_at = v_started
   where singleton;
  return true;
end
$$;

select sciscape_private.refresh_campaign_field_totals();

create function sciscape_worker_v1.campaign_fields()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_private.campaign_field_summary(c.paper_counts)
    from sciscape_private.campaign_field_totals_cache c
   where c.singleton
$$;

-- Discovery and page metadata for a single campaign digest: canonical ID,
-- equivalents, supersession, fields, effective parents, and paginated children.
create function sciscape_worker_v1.campaign_info(
  p_id text,
  p_limit integer default 20,
  p_before_at timestamptz default null,
  p_before_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_row sciscape_private.campaign_canonical%rowtype;
  v_canon_title text;
  v_canon_key_x text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
  v_equivalents jsonb;
  v_superseded_by jsonb;
  v_supersedes jsonb;
  v_fields jsonb;
  v_parents jsonb;
  v_children jsonb;
  v_has_more boolean := false;
  v_equiv_record jsonb;
  v_citing_papers bigint;
  v_update_count bigint := 0;
  v_updates jsonb := '[]'::jsonb;
  v_latest_update jsonb := null;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_row from sciscape_private.campaign_canonical cc where cc.id = p_id;
  if not found then
    return null;
  end if;

  select p.metadata ->> 'title', p.key_x into v_canon_title, v_canon_key_x
    from sciscape_private.publications p
   where p.id = v_row.canonical_id;

  if not v_row.is_canonical then
    select jsonb_build_object(
             'canonical_id', eq.canonical_id,
             'canonical_title', v_canon_title,
             'reason', eq.reason,
             'editor', eq.editor,
             'created_at', eq.created_at
           )
      into v_equiv_record
      from sciscape_private.campaign_equivalents eq
     where eq.alias_id = p_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', eq.alias_id,
           'title', p.metadata ->> 'title',
           'reason', eq.reason,
           'editor', eq.editor,
           'created_at', eq.created_at
         ) order by eq.alias_id), '[]'::jsonb)
    into v_equivalents
    from sciscape_private.campaign_equivalents eq
    join sciscape_private.publications p on p.id = eq.alias_id
   where eq.canonical_id = v_row.canonical_id;

  select jsonb_build_object(
           'id', s.replacement_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         )
    into v_superseded_by
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.replacement_id
   where s.older_id = p_id
   limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.older_id,
           'title', p.metadata ->> 'title',
           'reason', s.reason,
           'editor', s.editor,
           'created_at', s.created_at
         ) order by s.older_id), '[]'::jsonb)
    into v_supersedes
    from sciscape_private.campaign_supersessions s
    join sciscape_private.publications p on p.id = s.older_id
   where s.replacement_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'slug', f.slug,
           'name', f.name,
           'source', ecf.source,
           'search_approved', ecf.search_approved
         ) order by f.display_order, f.slug), '[]'::jsonb)
    into v_fields
    from sciscape_private.effective_campaign_fields ecf
    join sciscape_private.campaign_fields f on f.slug = ecf.field_slug
   where ecf.campaign_id = v_row.canonical_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', ecp.parent_id,
           'title', p.metadata ->> 'title',
           'source', ecp.source
         ) order by ecp.parent_id), '[]'::jsonb)
    into v_parents
    from sciscape_private.effective_campaign_parents ecp
    join sciscape_private.publications p on p.id = ecp.parent_id
   where ecp.child_id = v_row.canonical_id;

  with child_rows as (
    select p.id,
           p.metadata ->> 'title' as title,
           p.metadata ->> 'abstract' as abstract,
           coalesce(cc.citing_papers, 0::bigint) as citing_papers,
           greatest(p.accepted_at, cc.latest_paper_accepted_at) as campaign_activity_at,
           p.accepted_at,
           ecp.source
      from sciscape_private.effective_campaign_parents ecp
      join sciscape_private.visible_catalog v on v.id = ecp.child_id
      join sciscape_private.publications p on p.id = ecp.child_id
      left join sciscape_private.citation_counts_cache cc on cc.target_id = p.id
     where ecp.parent_id = v_row.canonical_id
       and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x)
       and (p_before_at is null or (greatest(p.accepted_at, cc.latest_paper_accepted_at), p.id) < (p_before_at, p_before_id))
     order by campaign_activity_at desc, p.id desc
     limit v_limit + 1
  ),
  trimmed as (
    select * from child_rows
     order by campaign_activity_at desc, id desc
     limit v_limit
  )
  select coalesce((select jsonb_agg(jsonb_build_object(
           'id', t.id,
           'title', t.title,
           'abstract', t.abstract,
           'citing_papers', t.citing_papers,
           'campaign_activity_at', t.campaign_activity_at,
           'accepted_at', t.accepted_at,
           'source', t.source
         ) order by t.campaign_activity_at desc, t.id desc) from trimmed t), '[]'::jsonb),
         (select count(*) > v_limit from child_rows)
    into v_children, v_has_more;

  -- Distinct public papers citing the canonical digest or any of its equivalents.
  select count(distinct e.source_id)
    into v_citing_papers
    from sciscape_private.citation_edges e
   where e.source_is_paper
     and e.target_id in (
           select (v_row.canonical_id collate "C")
           union
           select eq.alias_id from sciscape_private.campaign_equivalents eq
            where eq.canonical_id = v_row.canonical_id
         );

  -- Signed campaign updates from the canonical campaign's own signing key.
  with target_ids as (
    select (v_row.canonical_id collate "C") as id
    union
    select eq.alias_id from sciscape_private.campaign_equivalents eq
     where eq.canonical_id = v_row.canonical_id
  ),
  matched_updates as (
    select distinct p.id,
           p.metadata ->> 'title' as title,
           p.metadata ->> 'abstract' as abstract,
           p.accepted_at,
           p.signature
      from sciscape_private.citation_edges e
      join target_ids t on t.id = e.target_id
      join sciscape_private.visible_catalog v on v.id = e.source_id
      join sciscape_private.publications p on p.id = e.source_id
     where e.source_is_campaign_update
       and not e.source_is_campaign
       and p.key_x = v_canon_key_x
       and not exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x)
  ),
  ordered_updates as (
    select * from matched_updates
     order by accepted_at desc, id desc
  )
  select count(*)::bigint,
         coalesce((select jsonb_agg(jsonb_build_object(
           'id', u.id,
           'title', u.title,
           'abstract', u.abstract,
           'accepted_at', u.accepted_at,
           'proven_at', (select min(tp.gen_time) from sciscape_private.timestamp_proofs tp
                          where tp.signature_sha256 = sha256(u.signature))
         ) order by u.accepted_at desc, u.id desc) from (select * from ordered_updates limit 20) u), '[]'::jsonb),
         (select jsonb_build_object(
           'id', u.id,
           'title', u.title,
           'abstract', u.abstract,
           'accepted_at', u.accepted_at,
           'proven_at', (select min(tp.gen_time) from sciscape_private.timestamp_proofs tp
                          where tp.signature_sha256 = sha256(u.signature)),
           'descriptors', coalesce((select jsonb_agg(l.descriptor order by l.descriptor)
                                      from sciscape_private.permitted_locations l
                                     where l.publication_id = u.id), '[]'::jsonb)
         ) from ordered_updates u limit 1)
    into v_update_count, v_updates, v_latest_update
    from ordered_updates;

  return jsonb_build_object(
    'id', v_row.id,
    'title', v_row.metadata ->> 'title',
    'abstract', v_row.metadata ->> 'abstract',
    'canonical_id', v_row.canonical_id,
    'canonical_title', v_canon_title,
    'is_canonical', v_row.is_canonical,
    'same_question_as', v_equiv_record,
    'equivalents', v_equivalents,
    'superseded_by', v_superseded_by,
    'supersedes', v_supersedes,
    'fields', v_fields,
    'parents', v_parents,
    'children', v_children,
    'has_more_children', v_has_more,
    'canonical_citing_papers', v_citing_papers,
    'latest_update', v_latest_update,
    'updates', v_updates,
    'update_count', v_update_count
  );
end
$$;

-- Resolve search chip labels without loading field counts or campaign trees.
create function sciscape_worker_v1.campaign_scope(p_scope text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case
    when p_scope ~ '^[0-9a-f]{64}$' then (
      select jsonb_build_object(
        'label', coalesce(nullif(p.metadata ->> 'title', ''), cc.metadata ->> 'title', ''),
        'canonical_id', cc.canonical_id
      )
        from sciscape_private.campaign_canonical cc
        join sciscape_private.publications p on p.id = cc.canonical_id
       where cc.id = p_scope
    )
    else (
      select jsonb_build_object('label', f.name, 'canonical_id', null)
        from sciscape_private.campaign_fields f
       where f.slug = p_scope
    )
  end
$$;

-- Keep the combobox focused on one field and one campaign. Field prefixes
-- offer the field scope, while a complete field name can also suggest a root.
create function sciscape_worker_v1.campaign_suggestions(p_query text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with query as (
    select lower(regexp_replace(btrim(left(coalesce(p_query, ''), 300)), '\s+', ' ', 'g')) as text
  ), matched_field as materialized (
    select f.slug, f.name, lower(f.name) = q.text or f.slug = q.text as exact_match
    from sciscape_private.campaign_fields f cross join query q
    where char_length(q.text) >= 2
      and (strpos(' ' || lower(f.name), ' ' || q.text) > 0 or starts_with(f.slug, replace(q.text, ' ', '-')))
    order by exact_match desc, starts_with(lower(f.name), q.text) desc, f.display_order, f.slug
    limit 1
  ), field_members as materialized (
    select p.campaign_id
    from matched_field f
    join sciscape_private.effective_campaign_fields p on p.field_slug = f.slug
    where f.exact_match
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), field_roots as (
    select m.campaign_id
    from field_members m
    where not exists (
      select 1 from parents e
      join field_members p on p.campaign_id = e.parent_id
      where e.child_id = m.campaign_id
    )
  ), campaign_matches as (
    select c.id, c.metadata ->> 'title' as title
    from sciscape_private.campaign_canonical c
    cross join query q
    cross join lateral (select lower(regexp_replace(c.metadata ->> 'title', '^Campaign:\s*', '', 'i')) as title) t
    left join field_roots f on f.campaign_id = c.id
    where c.is_canonical and char_length(q.text) >= 2 and nullif(btrim(t.title), '') is not null
      and (t.title = q.text or f.campaign_id is not null or (
        char_length(q.text) >= 4 and strpos(' ' || regexp_replace(t.title, '[^[:alnum:]]+', ' ', 'g'), ' ' || q.text) > 0
      ))
    order by t.title = q.text desc, (f.campaign_id is not null) desc,
             exists (select 1 from parents p where p.child_id = c.id),
             starts_with(t.title, q.text) desc, c.accepted_at desc, c.id
    limit 1
  ), suggestions as (
    select f.slug as scope, f.name as label, 1 as position from matched_field f
    union all
    select id, title, 2 from campaign_matches
  )
  select coalesce(jsonb_agg(jsonb_build_object('scope', scope, 'label', label) order by position), '[]'::jsonb)
  from suggestions
$$;

-- Count all recent field papers and choose leaders by activity in each campaign branch.
create function sciscape_private.compute_campaign_field_activity(p_as_of timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with recursive recent_papers as materialized (
    select p.id, p.metadata -> 'categories' as categories
    from sciscape_private.publications p
    join sciscape_private.visible_catalog v on v.id = p.id
    where p.accepted_at between p_as_of - interval '24 hours' and p_as_of
      and not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
      and not coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
      and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
      and not sciscape_private.is_campaign_update_categories(p.metadata -> 'categories')
  ),
  placements as materialized (
    select campaign_id, field_slug from sciscape_private.effective_campaign_fields
  ),
  parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ),
  equivalents as materialized (
    select alias_id, canonical_id from sciscape_private.campaign_equivalents
  ),
  placed_campaigns as (
    select distinct campaign_id from placements
  ),
  cited_targets as materialized (
    select p.campaign_id as id, p.campaign_id from placed_campaigns p
     where not exists (select 1 from equivalents e where e.alias_id = p.campaign_id)
    union all
    select e.alias_id, p.campaign_id from placed_campaigns p
     join equivalents e on e.canonical_id = p.campaign_id
  ),
  cited_campaigns as (
    select e.source_id as paper_id, e.source_accepted_at as accepted_at, c.campaign_id
    from cited_targets c
    cross join lateral (
      select e.source_id, e.source_accepted_at from sciscape_private.citation_edges e
       where e.target_id = c.id and e.source_is_paper
         and e.source_accepted_at between p_as_of - interval '24 hours' and p_as_of
      offset 0
    ) e
    join recent_papers p on p.id = e.source_id
  ),
  ancestors(field_slug, campaign_id, paper_id, accepted_at) as (
    select f.field_slug, f.campaign_id, c.paper_id, c.accepted_at
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select a.field_slug, e.parent_id, a.paper_id, a.accepted_at
    from ancestors a
    join parents e on e.child_id = a.campaign_id
    join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
  ),
  root_papers as materialized (
    select a.* from ancestors a
    where not exists (
      select 1 from parents e
      join placements f on f.campaign_id = e.parent_id and f.field_slug = a.field_slug
      where e.child_id = a.campaign_id
    )
  ),
  subject_categories as materialized (
    select distinct categories from recent_papers
  ),
  matched_categories as materialized (
    select distinct c.categories, m.field_slug
    from subject_categories c
    cross join lateral sciscape_private.campaign_subject_matches(c.categories) m
  ),
  field_papers as (
    select f.field_slug, c.paper_id
    from cited_campaigns c join placements f on f.campaign_id = c.campaign_id
    union
    select m.field_slug, p.id
    from matched_categories m join recent_papers p using (categories)
  ),
  field_totals as (
    select field_slug, count(*) as papers
    from field_papers group by field_slug
  ),
  campaign_totals as (
    select field_slug, campaign_id, count(*) as papers, max(accepted_at) as latest_paper
    from root_papers group by field_slug, campaign_id
  ),
  leaders as (
    select distinct on (field_slug) field_slug, campaign_id
    from campaign_totals order by field_slug, papers desc, latest_paper desc, campaign_id
  ),
  distinct_leaders as (
    -- Link each campaign once, under its highest-ranked field.
    select distinct on (l.campaign_id) l.field_slug, l.campaign_id
    from leaders l
    join field_totals t on t.field_slug = l.field_slug
    join sciscape_private.campaign_fields f on f.slug = l.field_slug
    order by l.campaign_id, t.papers desc, f.display_order, f.slug
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'slug', f.slug, 'name', f.name, 'papers', t.papers,
      'campaign_id', l.campaign_id, 'campaign_title', p.metadata ->> 'title'
    ) order by t.papers desc, f.display_order, f.slug), '[]'::jsonb)
  from field_totals t
  join sciscape_private.campaign_fields f on f.slug = t.field_slug
  left join distinct_leaders l on l.field_slug = f.slug
  left join sciscape_private.publications p on p.id = l.campaign_id
$$;

create function sciscape_private.refresh_campaign_field_activity()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_started timestamptz;
  v_fields jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:campaign_field_activity', 0)) then
    return false;
  end if;

  v_started := clock_timestamp();
  if exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot
             where updated_at > v_started - interval '5 minutes') then
    return false;
  end if;

  -- Consume only the markers visible to the aggregation. A block committed
  -- while this statement runs still withdraws its result until the next tick.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_activity_visibility'
  )
  select sciscape_private.compute_campaign_field_activity(v_started) into v_fields;

  update sciscape_private.campaign_field_activity_cache
     set fields = v_fields, updated_at = v_started
   where singleton;
  return true;
end
$$;

create function sciscape_worker_v1.campaign_field_activity(p_limit integer)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'hours', 24,
    -- Older Workers require a campaign link on every row, including in D1.
    'fields', coalesce((
      select jsonb_agg(field order by position) from (
        select field, position
          from jsonb_array_elements(c.fields) with ordinality as f(field, position)
         where field ->> 'campaign_id' is not null
         order by position limit least(5, greatest(p_limit, 0))
      ) as linked_fields
    ), '[]'::jsonb),
    'active_fields', coalesce((
      select jsonb_agg(field order by position)
        from jsonb_array_elements(c.fields) with ordinality as f(field, position)
       where position <= least(5, greatest(p_limit, 0))
    ), '[]'::jsonb)
  )
    from sciscape_private.visible_campaign_field_activity_snapshot c
$$;

comment on function sciscape_worker_v1.campaign_field_activity(integer) is
  'Reads the rolling 24-hour homepage campaign activity snapshot; null while stale or withdrawn.';

-- Keep the three-entry response available for Workers deployed before p_limit.
create function sciscape_worker_v1.campaign_field_activity()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_worker_v1.campaign_field_activity(3)
$$;
