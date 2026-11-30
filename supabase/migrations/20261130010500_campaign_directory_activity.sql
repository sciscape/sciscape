create or replace view sciscape_private.effective_campaign_parents as
with canonical as materialized (
  select id, canonical_id from sciscape_private.campaign_canonical
),
suppressed as (
  select d.subject_id as raw_child,
         d.target_id as raw_parent,
         coalesce(sc.canonical_id, d.subject_id) as canon_child,
         coalesce(tc.canonical_id, d.target_id) as canon_parent
    from sciscape_private.active_campaign_decisions d
    left join canonical sc on sc.id = d.subject_id
    left join canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'suppress'
),
editorial_edges as (
  select distinct sc.canonical_id as child_id, tc.canonical_id as parent_id, 'editorial'::text as source
    from sciscape_private.active_campaign_decisions d
    join canonical sc on sc.id = d.subject_id
    join canonical tc on tc.id = d.target_id
   where d.decision_type = 'subcampaign_of'
     and d.action = 'approve'
     and sc.canonical_id <> tc.canonical_id
),
cited_edges as materialized (
  -- Read outgoing edges once per charter, even when the planner underestimates
  -- the number of visible charters. The target join only needs those edges.
  select src.id as raw_child, src.canonical_id as child_id, e.target_id
    from canonical src
    cross join lateral (
      select target_id from sciscape_private.citation_edges
       where source_id = src.id and source_is_campaign
       offset 0
    ) e
),
cited_parents as (
  select distinct src.raw_child,
         tgt.id as raw_parent,
         src.child_id,
         tgt.canonical_id as parent_id
    from cited_edges src
    join canonical tgt on tgt.id = src.target_id
   where tgt.id <> src.raw_child
     and src.child_id <> tgt.canonical_id
),
parent_counts as (
  select raw_child, count(distinct raw_parent) as eligible_count
    from cited_parents
   group by raw_child
),
inferred_edges as (
  select distinct r.child_id, r.parent_id, 'inferred'::text as source
    from cited_parents r
    join parent_counts cnt on cnt.raw_child = r.raw_child
   where cnt.eligible_count <= 4
     and not exists (
       select 1 from suppressed s
        where (s.raw_child = r.raw_child and s.raw_parent = r.raw_parent)
           or (s.canon_child = r.child_id and s.canon_parent = r.parent_id)
     )
),
combined as (
  select child_id, parent_id, source from editorial_edges
  union all
  select child_id, parent_id, source from inferred_edges
)
select child_id,
       parent_id,
       case when bool_or(source = 'editorial') then 'editorial' else 'inferred' end as source
  from combined
 group by child_id, parent_id;

-- Start with recent admissions and propagate each distinct paper up the campaign graph.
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

  with recursive recent_sources as materialized (
    select id from sciscape_private.publications
     where accepted_at > v_as_of - interval '24 hours' and accepted_at <= v_as_of
  ), canonical as materialized (
    select id, canonical_id, is_canonical, accepted_at
      from sciscape_private.campaign_canonical
  ), parents as materialized (
    select child_id, parent_id from sciscape_private.effective_campaign_parents
  ), recent_edges as materialized (
    -- Keep the admission window ahead of the target join in the query plan.
    select r.id as paper_id, e.target_id
      from recent_sources r
      cross join lateral (
        select target_id from sciscape_private.citation_edges
         where source_id = r.id and source_is_paper
         offset 0
      ) e
  ), citing(campaign_id, paper_id) as (
    select cc.canonical_id, e.paper_id
      from recent_edges e
      join canonical cc on cc.id = e.target_id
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

revoke all on function sciscape_worker_v1.campaign_directory_page(integer, timestamptz, text, bigint, timestamptz, text) from public;
grant execute on function sciscape_worker_v1.campaign_directory_page(integer, timestamptz, text, bigint, timestamptz, text) to anon, authenticated, service_role;
