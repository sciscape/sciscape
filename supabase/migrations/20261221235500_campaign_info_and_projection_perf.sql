-- Avoid security-barrier view scans in campaign_info and prune unused view columns in campaign_catalog, campaign_branch_papers, and campaign_member_papers.

create or replace function sciscape_worker_v1.campaign_catalog(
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

create or replace function sciscape_worker_v1.campaign_branch_papers(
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

create or replace function sciscape_worker_v1.campaign_member_papers(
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

create or replace function sciscape_worker_v1.campaign_info(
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
