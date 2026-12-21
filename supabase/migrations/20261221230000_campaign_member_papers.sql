-- Count papers a campaign cites as members beside papers that cite it.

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
      jsonb_agg(to_jsonb(p) || jsonb_build_object('included_by', s.included_by, 'contributes_to', s.contributes_to)
                order by s.accepted_at desc, s.id desc), '[]'::jsonb))
      from selected s
      cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = s.id limit 1) p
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

revoke all on sciscape_private.campaign_cited_papers from public, anon, authenticated, service_role;
grant select on sciscape_private.campaign_cited_papers to sciscape_operator;
revoke all on function sciscape_worker_v1.campaign_member_papers(text, integer, timestamptz, text),
  sciscape_worker_v1.campaign_member_previews(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_member_papers(text, integer, timestamptz, text),
  sciscape_worker_v1.campaign_member_previews(text, integer)
  to anon, authenticated, service_role;
