-- Report which charters each subcampaign cited, so a canonical campaign can show
-- the tree under each of its editor-linked equivalents separately.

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
  -- A subcampaign or any of its editor-linked equivalents may cite the canonical
  -- parent or one of the parent's equivalents; cited_targets keeps which parent
  -- charters were cited so each tree can be shown.
  branch_matches as materialized (
    select ecp.child_id as source_id,
           array_agg(distinct 'sci:sha256:' || ecp.parent_id order by 'sci:sha256:' || ecp.parent_id) as targets,
           array_remove(array_agg(distinct e.target_id order by e.target_id), null) as cited_targets
      from sciscape_private.effective_campaign_parents ecp
      join target_ids t on t.id = ecp.parent_id
      left join sciscape_private.campaign_canonical sc on sc.canonical_id = ecp.child_id
      left join sciscape_private.campaign_canonical tc on tc.canonical_id = ecp.parent_id
      left join sciscape_private.citation_edges e on e.source_id = sc.id and e.target_id = tc.id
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
    select p.id, bm.targets, bm.cited_targets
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
    select r.id, r.activity_at, r.cited_targets, t.target,
           row_number() over (partition by t.target order by r.activity_at desc, r.id desc) as position
      from ranked r cross join lateral unnest(r.targets) t(target)
     where p_kind = 'branches'
  ),
  selected as materialized (
    select id, activity_at, targets, cited_targets from single_list
    union all
    select id, activity_at, array_agg(target order by target), cited_targets
      from branch_edges
     where position <= greatest(0, least(p_limit, case when cardinality(p_targets) = 1 then 51 else 13 end))
     group by id, activity_at, cited_targets
  )
  select to_jsonb(p)
         || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
         || case when r.cited_targets is null then '{}'::jsonb else jsonb_build_object('cited_targets', r.cited_targets) end
    from selected r
    cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
   order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

notify pgrst, 'reload schema';
