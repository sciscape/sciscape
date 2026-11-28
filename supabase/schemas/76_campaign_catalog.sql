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
  p_before_id text default null
)
returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  -- Deduplicate citation sources first, retaining all selected parent links.
  with identities as materialized (
    select id, canonical_id from sciscape_private.campaign_identities
    where p_kind in ('roots', 'featured', 'branches')
  ), edges as materialized (
    select child_id, parent_id from sciscape_private.campaign_parents
    where p_kind in ('roots', 'branches')
  ), matches as materialized (
    select c.source_id, array_agg(distinct c.target_key) as targets
    from sciscape_private.citations c
    where p_kind in ('papers', 'workflows')
      and c.target_key like 'sci:sha256:%'
      and c.target_key = any(p_targets[1:24])
    group by c.source_id
    union all
    select e.child_id, array_agg('sci:sha256:' || requested.id order by requested.id)
    from identities requested
    join edges e on e.parent_id = requested.canonical_id
    where p_kind = 'branches' and requested.id in (select substr(key, 12) from unnest(p_targets[1:24]) key where key like 'sci:sha256:%')
    group by e.child_id
  ),
  candidates as materialized (
    select p.id, null::text[] as targets
    from sciscape_private.publications p
    where p_kind in ('roots', 'featured')
      and p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or p.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
    union all
    select m.campaign_id, null::text[] from sciscape_private.campaign_field_members m
    join sciscape_private.publications p on p.id = m.campaign_id
    where p_kind = 'field' and m.slug = p_targets[1] and m.decision = 'add'
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
    union all
    select p.id, m.targets
    from matches m join sciscape_private.publications p on p.id = m.source_id
    where p.accepted_at is not null
      and (p_before_at is null or (p.accepted_at, p.id) < (p_before_at, p_before_id))
      and (p_kind <> 'papers' or not (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb))
      and (p_kind <> 'workflows' or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb)
      and (p_kind = 'branches') = (
        coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
        or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
      )
  ),
  -- Point lookups enforce catalog visibility and compute the requested ranking.
  ranked as materialized (
    select v.id, v.activity_at, c.targets, v.vote_score
    from candidates c
    cross join lateral (
      select p.id, p.vote_score, case when p_kind = 'branches' then p.campaign_activity_at else p.accepted_at end as activity_at
      from sciscape_catalog_v1.publications p
      where p.id = c.id
        and (p_kind = 'papers' or not p.revoked)
        and (p_kind not in ('roots', 'featured') or exists (
          select 1 from identities i where i.id = p.id and i.canonical_id = p.id
        ))
        and (p_kind <> 'roots' or not exists (
          select 1 from edges e where e.child_id = p.id
        ))
        and (p_kind <> 'featured' or p.citing_papers >= 10)
      limit 1
    ) v
  ),
  single_list as (
    select id, activity_at, targets from ranked where p_kind <> 'branches'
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
    select * from single_list
    union all
    select id, activity_at, array_agg(target order by target)
    from branch_edges
    -- Keep the directory's bounded preview independent for each parent.
    where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
    group by id, activity_at
  )
  select to_jsonb(p) || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
  from selected r
  cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
  order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;
