-- Resolve each signed tag independently. Biology's q-bio.* mapping is a
-- fallback when that arXiv tag has no exact field mapping.
create function sciscape_private.campaign_subject_matches(p_categories jsonb)
returns table(field_slug text, scheme text, code text)
language sql stable set search_path = ''
as $$
  select distinct s.field_slug, s.scheme, c.item ->> 'code'
  from jsonb_array_elements(
    case when jsonb_typeof(p_categories) = 'array' then p_categories else '[]'::jsonb end
  ) c(item)
  join sciscape_private.campaign_field_subjects s
    on (s.scheme || ':' || s.code_pattern) = any(sciscape_private.category_match_keys(jsonb_build_array(c.item)))
  where not (
    s.field_slug = 'biology' and s.scheme = 'arxiv' and s.code_pattern = 'q-bio.*'
    and exists (
      select 1 from sciscape_private.campaign_field_subjects exact
      where exact.scheme = s.scheme and exact.code_pattern = c.item ->> 'code'
    )
  )
$$;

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
cited_parents as (
  select distinct src.id as raw_child,
         tgt.id as raw_parent,
         src.canonical_id as child_id,
         tgt.canonical_id as parent_id
    from sciscape_private.citation_edges e
    join canonical src on src.id = e.source_id
    join canonical tgt on tgt.id = e.target_id
   where e.source_is_campaign
     and tgt.id <> src.id
     and src.canonical_id <> tgt.canonical_id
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

create or replace view sciscape_private.effective_campaign_fields as
with recursive
canonical as materialized (
  select id, canonical_id, is_canonical, metadata from sciscape_private.campaign_canonical
),
parents as materialized (
  select child_id, parent_id from sciscape_private.effective_campaign_parents
),
editorial_approved as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join canonical cc on cc.id = d.subject_id
    join sciscape_private.campaign_fields f on f.slug = d.target_id
   where d.decision_type = 'field_placement'
     and d.action = 'approve'
),
editorial_suppressed as (
  select distinct cc.canonical_id as campaign_id, d.target_id as field_slug
    from sciscape_private.active_campaign_decisions d
    join canonical cc on cc.id = d.subject_id
   where d.decision_type = 'field_placement'
     and d.action = 'suppress'
),
subject_defaults as (
  select distinct cc.id as campaign_id, sm.field_slug collate "C" as field_slug
    from canonical cc
    cross join lateral sciscape_private.campaign_subject_matches(cc.metadata -> 'categories') sm
   where cc.is_canonical
     and not exists (
       select 1 from editorial_suppressed s
        where s.campaign_id = cc.id and s.field_slug = sm.field_slug
     )
),
-- Step 1a: Propagate editorial approvals and root subject defaults down the DAG.
seed_roots as (
  select ea.campaign_id, ea.field_slug, 'editorial'::text as origin, true as search_approved
    from editorial_approved ea
  union all
  select sd.campaign_id, sd.field_slug, 'subject'::text as origin, false as search_approved
    from subject_defaults sd
   where not exists (select 1 from parents p where p.child_id = sd.campaign_id)
     and not exists (select 1 from editorial_approved ea where ea.campaign_id = sd.campaign_id and ea.field_slug = sd.field_slug)
),
seed_tree(campaign_id, field_slug, origin, search_approved, depth) as (
  select sr.campaign_id, sr.field_slug, sr.origin, sr.search_approved, 0
    from seed_roots sr
  union all
  select ecp.child_id, st.field_slug, 'inherited'::text, st.search_approved, st.depth + 1
    from seed_tree st
    join parents ecp on ecp.parent_id = st.campaign_id
   where not exists (
     select 1 from editorial_suppressed s
      where s.campaign_id = ecp.child_id and s.field_slug = st.field_slug
   )
) cycle campaign_id, field_slug set is_cycle using path,
-- Step 2: Campaigns that received no inherited placement fall back to their own subject tags,
-- which then also propagate to any descendants that lack inherited placement.
fallback_tree(campaign_id, field_slug, origin, search_approved) as (
  select sd.campaign_id, sd.field_slug, 'subject'::text, false
    from subject_defaults sd
   where not exists (select 1 from seed_tree st where st.campaign_id = sd.campaign_id)
  union all
  select ecp.child_id, ft.field_slug, 'inherited'::text, false
    from fallback_tree ft
    join parents ecp on ecp.parent_id = ft.campaign_id
   where not exists (select 1 from seed_tree st where st.campaign_id = ecp.child_id)
     and not exists (
       select 1 from editorial_suppressed s
        where s.campaign_id = ecp.child_id and s.field_slug = ft.field_slug
     )
) cycle campaign_id, field_slug set is_cycle using path,
all_placements as (
  select campaign_id, field_slug, origin, search_approved from seed_tree
  union all
  select campaign_id, field_slug, origin, search_approved from fallback_tree
)
select campaign_id,
       field_slug,
       case
         when bool_or(origin = 'editorial') then 'editorial'
         when bool_or(origin = 'inherited') then 'inherited'
         else 'subject'
       end as source,
       bool_or(search_approved) as search_approved
  from all_placements
 group by campaign_id, field_slug;

create or replace function sciscape_private.search_catalog_scoped(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_scope text := lower(btrim(coalesce(p ->> 'campaign', '')));
  v_contributions_only boolean := coalesce((p ->> 'contributions_only')::boolean, false);
  v_max_charters integer := greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500));
  v_is_field boolean := false;
  v_canonical_id text;
  v_charter_ids text[] := '{}'::text[];
  v_subject_keys text[] := '{}'::text[];
  v_result jsonb;
begin
  select exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_scope) into v_is_field;

  if v_is_field then
    if not v_contributions_only then
      select coalesce(array_agg(distinct s.scheme || ':' || s.code_pattern order by s.scheme || ':' || s.code_pattern), '{}'::text[])
        into v_subject_keys
        from sciscape_private.campaign_field_subjects s
       where s.field_slug = v_scope;
    end if;

    -- Use the same approved placements as the directory, including editorial
    -- suppressions. A direct digest scope follows the campaign graph itself.
    with approved_charters as materialized (
      select campaign_id from sciscape_private.effective_campaign_fields
      where field_slug = v_scope and search_approved
    ), expanded as (
      select campaign_id as id from approved_charters
      union
      select eq.alias_id
        from approved_charters a
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = a.campaign_id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;

  elsif v_scope ~ '^[0-9a-f]{64}$' then
    select cc.canonical_id into v_canonical_id
      from sciscape_private.campaign_canonical cc
     where cc.id = v_scope;

    if v_canonical_id is null then
      raise exception using errcode = 'P0002', message = 'unknown campaign scope';
    end if;

    with recursive
    walk(id) as (
      select (v_canonical_id collate "C") as id
      union
      select ecp.child_id
        from walk w
        join sciscape_private.effective_campaign_parents ecp on ecp.parent_id = w.id
    ),
    expanded as (
      select w.id from walk w
      union
      select eq.alias_id
        from walk w
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = w.id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;
  else
    raise exception using errcode = 'P0002', message = 'unknown campaign scope';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) > v_max_charters then
    raise exception using errcode = '54000', message = 'campaign scope exceeds maximum reachable charters';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) = 0 and coalesce(cardinality(v_subject_keys), 0) = 0 then
    return '[]'::jsonb;
  end if;

  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), campaign_hits as materialized (
    select e.source_id as id,
           array_agg(e.target_id order by e.target_id) as cited_ids
      from sciscape_private.citation_edges e
     where e.target_id = any(v_charter_ids)
       and not e.source_is_campaign
     group by e.source_id
  ), subject_candidates as materialized (
    -- The GIN index narrows the candidates. Resolve specificity once for
    -- each distinct category array, then join the results back to the papers.
    select pub.id, pub.metadata -> 'categories' as categories
      from sciscape_private.publications pub
     where cardinality(v_subject_keys) > 0
       and pub.accepted_at is not null
       and not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and sciscape_private.category_match_keys(pub.metadata -> 'categories') && v_subject_keys
  ), subject_categories as materialized (
    select distinct categories from subject_candidates
  ), matched_categories as materialized (
    select c.categories
      from subject_categories c
     where exists (
       select 1 from sciscape_private.campaign_subject_matches(c.categories) sm
        where sm.field_slug = v_scope
     )
  ), subject_hits as (
    select c.id
      from subject_candidates c
      join matched_categories m using (categories)
  ), scoped_membership as materialized (
    select coalesce(ch.id, sh.id) as id,
           coalesce(ch.cited_ids, '{}'::text[]) as cited_ids,
           (sh.id is not null) as subject_matched
      from campaign_hits ch
      full outer join subject_hits sh on sh.id = ch.id
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata,
           sm.cited_ids, sm.subject_matched
      from scoped_membership sm
      join sciscape_private.publications pub on pub.id = sm.id
      join sciscape_private.visible_catalog visible on visible.id = pub.id
      cross join query a
     where not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (a.account is null or exists (
         select 1 from sciscape_private.admission_claims ac
         join sciscape_private.account_claims c on c.id = ac.claim_id
         where ac.publication_id = pub.id
           and strpos(a.account, ':') > 1
           and c.account_type = split_part(a.account, ':', 1)
           and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
       and (a.publisher is null or exists (
         select 1 from sciscape_catalog_v1.publications display
         where display.id = pub.id and (
           exists (select 1 from jsonb_array_elements(display.publisher_names) n
                   where strpos(lower(n ->> 'name'), a.publisher) > 0)
           or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                   where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
         )))
  ), matches as (
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched,
      round(1000000000::numeric * (
        ts_rank(e.search_text, a.exact_query, 32)::numeric +
        ts_rank(sciscape_private.catalog_stemmed_text(e.metadata), a.stemmed_query, 32)::numeric
      ))::bigint as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched, 0::bigint from eligible e cross join query a
    where a.q is null
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'cited' then coalesce(c.n, 0)
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and e.target_id = m.id
        and e.source_accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value,
      'match_reasons', jsonb_build_object(
        'subjects', case when page.subject_matched then coalesce((
          select jsonb_agg(jsonb_build_object('scheme', sm.scheme, 'code', sm.code) order by sm.scheme, sm.code)
            from sciscape_private.campaign_subject_matches(d.categories) sm
           where sm.field_slug = v_scope
        ), '[]'::jsonb) else '[]'::jsonb end,
        'campaigns', case when cardinality(page.cited_ids) > 0 then coalesce((
          select jsonb_agg(jsonb_build_object(
                   'cited_id', cid,
                   'canonical_id', coalesce(cc.canonical_id, cid),
                   'title', cp.metadata ->> 'title'
                 ) order by cid)
            from unnest(page.cited_ids) as cid
            join sciscape_private.publications cp on cp.id = cid
            left join sciscape_private.campaign_canonical cc on cc.id = cid
        ), '[]'::jsonb) else '[]'::jsonb end
      ))
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
    into v_result
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d;

  return v_result;
end
$$;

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
  select to_jsonb(p)
         || case when r.targets is null then '{}'::jsonb else jsonb_build_object('targets', r.targets) end
         || case when r.cited_targets is null then '{}'::jsonb else jsonb_build_object('cited_targets', r.cited_targets) end
    from selected r
    cross join lateral (select * from sciscape_catalog_v1.publications p where p.id = r.id limit 1) p
   order by case when p_kind = 'workflows' then p.vote_score else 0 end desc, r.activity_at desc, r.id desc
$$;

create function sciscape_private.campaign_field_summary(p_since timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with field_placements as materialized (
    select campaign_id, field_slug, search_approved
      from sciscape_private.effective_campaign_fields
  ),
  field_charters as (
    select field_slug, campaign_id as id from field_placements where search_approved
    union
    select p.field_slug, eq.alias_id
      from field_placements p
      join sciscape_private.campaign_equivalents eq on eq.canonical_id = p.campaign_id
     where p.search_approved
  ),
  field_campaign_papers as (
    select fc.field_slug, e.source_id as paper_id
      from field_charters fc
      join sciscape_private.citation_edges e on e.target_id = fc.id
     where not e.source_is_campaign
       and (p_since is null or e.source_is_paper)
       and e.source_accepted_at between coalesce(p_since, '-infinity'::timestamptz)
         and case when p_since is null then 'infinity'::timestamptz else now() end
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
       and (p_since is null or not sciscape_private.is_workflow_categories(p.metadata -> 'categories'))
       and p.accepted_at between coalesce(p_since, '-infinity'::timestamptz)
         and case when p_since is null then 'infinity'::timestamptz else now() end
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
  ),
  field_campaign_counts as (
    select field_slug, count(*) as campaign_count,
           count(*) filter (where search_approved) as approved_campaign_count
    from field_placements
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
      'paper_count', coalesce(fp.paper_count, 0)
    ) order by f.display_order, f.slug
  ), '[]'::jsonb)
  from sciscape_private.campaign_fields f
  left join field_papers fp on fp.field_slug = f.slug
  left join field_campaign_counts fcc on fcc.field_slug = f.slug
$$;

-- The discovery API reports all-time counts. Directory tiles use the rolling day.
create or replace function sciscape_worker_v1.campaign_fields()
returns jsonb
language sql stable security definer set search_path = ''
as $$ select sciscape_private.campaign_field_summary(null) $$;

create function sciscape_worker_v1.campaign_fields(p_recent boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select sciscape_private.campaign_field_summary(
    case when p_recent then now() - interval '24 hours' end
  )
$$;

revoke all on function sciscape_private.campaign_field_summary(timestamptz) from public, anon, authenticated, service_role;
revoke all on function sciscape_worker_v1.campaign_fields(boolean) from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.campaign_fields(boolean) to anon, authenticated, service_role;

-- Refresh field-dependent cache versions after the matching rule changes.
update sciscape_private.campaign_fields set updated_at = now() where slug = 'biology';

revoke all on function sciscape_private.campaign_subject_matches(jsonb) from public, anon, authenticated, service_role;
grant execute on function sciscape_private.campaign_subject_matches(jsonb) to sciscape_operator;
