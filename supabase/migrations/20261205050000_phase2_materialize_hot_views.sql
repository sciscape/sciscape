set local lock_timeout = '3s';

-- 1. Materialize active_blocks into active_blocks_cache.
create table sciscape_private.active_blocks_cache (
  target_type text not null,
  target_value text not null,
  event_id bigint not null,
  reason text not null,
  operator text not null,
  blocked_at timestamptz not null,
  primary key (target_type, target_value)
);
comment on table sciscape_private.active_blocks_cache is
  'Derived current active blocks from block_events. Rebuilt after restore by refresh_active_blocks().';

create function sciscape_private.refresh_active_blocks()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from sciscape_private.active_blocks_cache;
  insert into sciscape_private.active_blocks_cache (target_type, target_value, event_id, reason, operator, blocked_at)
  select e.target_type, e.target_value, e.id, e.reason, e.operator, e.created_at
    from (select distinct on (b.target_type, b.target_value) b.*
            from sciscape_private.block_events b
           order by b.target_type, b.target_value, b.id desc) e
   where e.action = 'block';
end
$$;

create function sciscape_private.sync_active_blocks_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.active_blocks_cache;
    return null;
  end if;

  with latest as materialized (
    select distinct on (b.target_type, b.target_value)
           b.target_type, b.target_value, b.id as event_id, b.action, b.reason, b.operator, b.created_at
      from new_rows b
     order by b.target_type, b.target_value, b.id desc
  ), cleared as (
    delete from sciscape_private.active_blocks_cache c
      using latest l
     where c.target_type = l.target_type
       and c.target_value = l.target_value
       and l.action = 'clear'
       and c.event_id <= l.event_id
  )
  insert into sciscape_private.active_blocks_cache as c
    (target_type, target_value, event_id, reason, operator, blocked_at)
  select l.target_type, l.target_value, l.event_id, l.reason, l.operator, l.created_at
    from latest l
   where l.action = 'block'
  on conflict (target_type, target_value) do update
     set event_id = excluded.event_id,
         reason = excluded.reason,
         operator = excluded.operator,
         blocked_at = excluded.blocked_at
   where excluded.event_id >= c.event_id;
  return null;
end
$$;

create trigger a_active_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.sync_active_blocks_cache();
create trigger a_active_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.sync_active_blocks_cache();

select sciscape_private.refresh_active_blocks();

create or replace view sciscape_private.active_blocks as
select event_id, target_type, target_value, reason, operator, blocked_at
  from sciscape_private.active_blocks_cache;

-- 2. Materialize vote_counts into vote_counts_cache.
create index current_votes_key_x on sciscape_private.current_votes (key_x, publication_id);

create table sciscape_private.vote_counts_cache (
  publication_id text collate "C" primary key,
  upvotes bigint not null default 0,
  downvotes bigint not null default 0,
  vote_score bigint not null default 0
);
comment on table sciscape_private.vote_counts_cache is
  'Derived per-publication vote totals from account_votes. Rebuilt after restore by refresh_vote_counts(null).';

create index vote_counts_cache_score on sciscape_private.vote_counts_cache (vote_score desc, publication_id desc);

create function sciscape_private.refresh_vote_counts(p_publications text[] default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_publications is not null and cardinality(p_publications) = 0 then
    return;
  end if;

  with fresh as materialized (
    select av.publication_id,
           count(*) filter (where av.value = 1) as upvotes,
           count(*) filter (where av.value = -1) as downvotes,
           sum(av.value)::bigint as vote_score
      from sciscape_private.account_votes av
     where p_publications is null or av.publication_id = any(p_publications)
     group by av.publication_id
  ), removed as (
    delete from sciscape_private.vote_counts_cache c
     where (p_publications is null or c.publication_id = any(p_publications))
       and not exists (select 1 from fresh f where f.publication_id = c.publication_id)
  )
  insert into sciscape_private.vote_counts_cache as c (publication_id, upvotes, downvotes, vote_score)
  select f.publication_id, f.upvotes, f.downvotes, f.vote_score
    from fresh f
  on conflict (publication_id) do update
     set upvotes = excluded.upvotes,
         downvotes = excluded.downvotes,
         vote_score = excluded.vote_score
   where (c.upvotes, c.downvotes, c.vote_score) is distinct from (excluded.upvotes, excluded.downvotes, excluded.vote_score);
end
$$;

create function sciscape_private.vote_counts_current_votes_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.vote_counts_cache;
    return null;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct publication_id) into v_pubs from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct publication_id) into v_pubs from old_rows;
  else
    select array_agg(distinct publication_id) into v_pubs
      from (select publication_id from new_rows union all select publication_id from old_rows) u;
  end if;
  if v_pubs is not null then
    perform sciscape_private.refresh_vote_counts(v_pubs);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_inserted after insert on sciscape_private.current_votes
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_updated after update on sciscape_private.current_votes
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_deleted after delete on sciscape_private.current_votes
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();
create trigger z_vote_counts_truncated after truncate on sciscape_private.current_votes
  for each statement execute function sciscape_private.vote_counts_current_votes_changed();

create function sciscape_private.vote_counts_vote_claims_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.vote_counts_cache;
    return null;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct ve.publication_id) into v_pubs
      from new_rows n join sciscape_private.vote_events ve on ve.id = n.vote_id;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct ve.publication_id) into v_pubs
      from old_rows o join sciscape_private.vote_events ve on ve.id = o.vote_id;
  end if;
  if v_pubs is not null then
    perform sciscape_private.refresh_vote_counts(v_pubs);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_claims_inserted after insert on sciscape_private.vote_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();
create trigger z_vote_counts_claims_deleted after delete on sciscape_private.vote_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();
create trigger z_vote_counts_claims_truncated after truncate on sciscape_private.vote_claims
  for each statement execute function sciscape_private.vote_counts_vote_claims_changed();

create function sciscape_private.vote_counts_keys_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keys text[];
  v_pubs text[];
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_vote_counts(null);
    return null;
  elsif tg_table_name = 'revocations' then
    if tg_op = 'INSERT' then
      select array_agg(distinct key_x) into v_keys from new_rows;
    elsif tg_op = 'DELETE' then
      select array_agg(distinct key_x) into v_keys from old_rows;
    else
      select array_agg(distinct key_x) into v_keys
        from (select key_x from new_rows union all select key_x from old_rows) u;
    end if;
  elsif tg_table_name = 'account_claims' then
    if tg_op = 'INSERT' then
      select array_agg(distinct key_x) into v_keys from new_rows;
    elsif tg_op = 'DELETE' then
      select array_agg(distinct key_x) into v_keys from old_rows;
    else
      select array_agg(distinct k) into v_keys
        from (
          select n.key_x as k from new_rows n join old_rows o on o.id = n.id
           where (n.key_x, n.account_type, n.account_id, n.invalidated_at)
                 is distinct from (o.key_x, o.account_type, o.account_id, o.invalidated_at)
          union all
          select o.key_x as k from new_rows n join old_rows o on o.id = n.id
           where (n.key_x, n.account_type, n.account_id, n.invalidated_at)
                 is distinct from (o.key_x, o.account_type, o.account_id, o.invalidated_at)
        ) u;
    end if;
  end if;

  if v_keys is not null then
    select array_agg(distinct pid) into v_pubs
      from (
        select cv.publication_id as pid
          from sciscape_private.current_votes cv
         where cv.key_x = any(v_keys)
        union
        select cv.publication_id as pid
          from sciscape_private.publications p
          join sciscape_private.current_votes cv on cv.publication_id = p.id
         where p.key_x = any(v_keys)
      ) affected;
    if v_pubs is not null then
      perform sciscape_private.refresh_vote_counts(v_pubs);
    end if;
  end if;
  return null;
end
$$;

create trigger z_vote_counts_revocations_inserted after insert on sciscape_private.revocations
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_updated after update on sciscape_private.revocations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_deleted after delete on sciscape_private.revocations
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_revocations_truncated after truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.vote_counts_keys_changed();

create trigger z_vote_counts_claims_ac_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.vote_counts_keys_changed();
create trigger z_vote_counts_claims_ac_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.vote_counts_keys_changed();

create function sciscape_private.vote_counts_blocks_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE'
     or exists (select 1 from new_rows where target_type in ('publication', 'key', 'account', 'domain_pattern')) then
    perform sciscape_private.refresh_vote_counts(null);
  end if;
  return null;
end
$$;

create trigger z_vote_counts_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.vote_counts_blocks_changed();
create trigger z_vote_counts_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.vote_counts_blocks_changed();

select sciscape_private.refresh_vote_counts(null);

create or replace view sciscape_private.vote_counts as
select publication_id, upvotes, downvotes, vote_score
  from sciscape_private.vote_counts_cache;

-- 3. Materialize per-target citation counts from citation_edges.
create index citation_edges_source_accepted on sciscape_private.citation_edges (source_accepted_at desc);

create table sciscape_private.citation_counts_cache (
  target_id text collate "C" primary key,
  citing_publications bigint not null default 0,
  citing_papers bigint not null default 0,
  latest_paper_accepted_at timestamptz
);
comment on table sciscape_private.citation_counts_cache is
  'Derived per-target citation counts from citation_edges. Rebuilt after restore by refresh_citation_counts(null).';

create index citation_counts_cache_pubs on sciscape_private.citation_counts_cache (citing_publications desc, target_id desc);

create function sciscape_private.refresh_citation_counts(p_targets text[] default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_targets is not null and cardinality(p_targets) = 0 then
    return;
  end if;

  with fresh as materialized (
    select e.target_id,
           count(*) as citing_publications,
           count(*) filter (where e.source_is_paper) as citing_papers,
           max(e.source_accepted_at) filter (where e.source_is_paper) as latest_paper_accepted_at
      from sciscape_private.citation_edges e
     where p_targets is null or e.target_id = any(p_targets)
     group by e.target_id
  ), removed as (
    delete from sciscape_private.citation_counts_cache c
     where (p_targets is null or c.target_id = any(p_targets))
       and not exists (select 1 from fresh f where f.target_id = c.target_id)
  )
  insert into sciscape_private.citation_counts_cache as c
    (target_id, citing_publications, citing_papers, latest_paper_accepted_at)
  select f.target_id, f.citing_publications, f.citing_papers, f.latest_paper_accepted_at
    from fresh f
  on conflict (target_id) do update
     set citing_publications = excluded.citing_publications,
         citing_papers = excluded.citing_papers,
         latest_paper_accepted_at = excluded.latest_paper_accepted_at
   where (c.citing_publications, c.citing_papers, c.latest_paper_accepted_at)
         is distinct from (excluded.citing_publications, excluded.citing_papers, excluded.latest_paper_accepted_at);
end
$$;

create function sciscape_private.citation_counts_edges_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_targets text[];
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.citation_counts_cache;
    return null;
  elsif tg_op = 'INSERT' then
    select array_agg(distinct target_id) into v_targets from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct target_id) into v_targets from old_rows;
  else
    select array_agg(distinct target_id) into v_targets
      from (select target_id from new_rows union all select target_id from old_rows) u;
  end if;
  if v_targets is not null then
    perform sciscape_private.refresh_citation_counts(v_targets);
  end if;
  return null;
end
$$;

create trigger z_citation_counts_inserted after insert on sciscape_private.citation_edges
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_counts_edges_changed();
create trigger z_citation_counts_updated after update on sciscape_private.citation_edges
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_counts_edges_changed();
create trigger z_citation_counts_deleted after delete on sciscape_private.citation_edges
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_counts_edges_changed();
create trigger z_citation_counts_truncated after truncate on sciscape_private.citation_edges
  for each statement execute function sciscape_private.citation_counts_edges_changed();

select sciscape_private.refresh_citation_counts(null);

-- 4. Materialize effective_campaign_parents and effective_campaign_fields.
create view sciscape_private.effective_campaign_parents_live as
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

create table sciscape_private.effective_campaign_parents_cache (
  child_id text collate "C" not null,
  parent_id text collate "C" not null,
  source text not null,
  primary key (child_id, parent_id)
);
comment on table sciscape_private.effective_campaign_parents_cache is
  'Derived effective campaign parent DAG. Rebuilt after restore by refresh_campaign_graph().';

create index effective_campaign_parents_cache_parent
  on sciscape_private.effective_campaign_parents_cache (parent_id, child_id);

create or replace view sciscape_private.effective_campaign_parents as
select child_id, parent_id, source
  from sciscape_private.effective_campaign_parents_cache;

create view sciscape_private.effective_campaign_fields_live as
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

create table sciscape_private.effective_campaign_fields_cache (
  campaign_id text collate "C" not null,
  field_slug text collate "C" not null,
  source text not null,
  search_approved boolean not null,
  primary key (campaign_id, field_slug)
);
comment on table sciscape_private.effective_campaign_fields_cache is
  'Derived effective campaign field placements. Rebuilt after restore by refresh_campaign_graph().';

create index effective_campaign_fields_cache_field
  on sciscape_private.effective_campaign_fields_cache (field_slug, campaign_id);

create or replace view sciscape_private.effective_campaign_fields as
select campaign_id, field_slug, source, search_approved
  from sciscape_private.effective_campaign_fields_cache;

create function sciscape_private.refresh_campaign_graph()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('sciscape:campaign_graph_cache', 0));

  with fresh as materialized (
    select child_id, parent_id, source
      from sciscape_private.effective_campaign_parents_live
  ), removed as (
    delete from sciscape_private.effective_campaign_parents_cache c
     where not exists (select 1 from fresh f where f.child_id = c.child_id and f.parent_id = c.parent_id)
  )
  insert into sciscape_private.effective_campaign_parents_cache as c (child_id, parent_id, source)
  select f.child_id, f.parent_id, f.source from fresh f
  on conflict (child_id, parent_id) do update
     set source = excluded.source
   where c.source is distinct from excluded.source;

  with fresh as materialized (
    select campaign_id, field_slug, source, search_approved
      from sciscape_private.effective_campaign_fields_live
  ), removed as (
    delete from sciscape_private.effective_campaign_fields_cache c
     where not exists (select 1 from fresh f where f.campaign_id = c.campaign_id and f.field_slug = c.field_slug)
  )
  insert into sciscape_private.effective_campaign_fields_cache as c (campaign_id, field_slug, source, search_approved)
  select f.campaign_id, f.field_slug, f.source, f.search_approved from fresh f
  on conflict (campaign_id, field_slug) do update
     set source = excluded.source,
         search_approved = excluded.search_approved
   where (c.source, c.search_approved) is distinct from (excluded.source, excluded.search_approved);
end
$$;

create function sciscape_private.campaign_graph_publications_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    delete from sciscape_private.effective_campaign_fields_cache;
    delete from sciscape_private.effective_campaign_parents_cache;
    return null;
  elsif tg_op = 'INSERT' then
    if exists (select 1 from new_rows n where n.accepted_at is not null and sciscape_private.is_campaign_categories(n.metadata -> 'categories')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_op = 'DELETE' then
    if exists (select 1 from old_rows o where o.accepted_at is not null and sciscape_private.is_campaign_categories(o.metadata -> 'categories')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  else
    if exists (
      select 1 from new_rows n join old_rows o on o.id = n.id
       where (n.accepted_at, n.key_x, n.metadata -> 'categories') is distinct from (o.accepted_at, o.key_x, o.metadata -> 'categories')
         and (sciscape_private.is_campaign_categories(n.metadata -> 'categories')
              or sciscape_private.is_campaign_categories(o.metadata -> 'categories'))
    ) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_pubs_inserted after insert on sciscape_private.publications
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_updated after update on sciscape_private.publications
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_deleted after delete on sciscape_private.publications
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_publications_changed();
create trigger z_campaign_graph_pubs_truncated after truncate on sciscape_private.publications
  for each statement execute function sciscape_private.campaign_graph_publications_changed();

create function sciscape_private.campaign_graph_edges_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_campaign_graph();
  elsif tg_op = 'INSERT' then
    if exists (select 1 from new_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_op = 'DELETE' then
    if exists (select 1 from old_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  else
    if exists (select 1 from new_rows where source_is_campaign)
       or exists (select 1 from old_rows where source_is_campaign) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_edges_inserted after insert on sciscape_private.citation_edges
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_updated after update on sciscape_private.citation_edges
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_deleted after delete on sciscape_private.citation_edges
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_edges_changed();
create trigger z_campaign_graph_edges_truncated after truncate on sciscape_private.citation_edges
  for each statement execute function sciscape_private.campaign_graph_edges_changed();

create function sciscape_private.campaign_graph_policy_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_campaign_graph();
    return null;
  end if;

  if tg_table_name = 'revocations' then
    if tg_op = 'INSERT' then
      if exists (
        select 1 from new_rows n join sciscape_private.publications p on p.key_x = n.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    elsif tg_op = 'DELETE' then
      if exists (
        select 1 from old_rows o join sciscape_private.publications p on p.key_x = o.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    else
      if exists (
        select 1 from new_rows n join sciscape_private.publications p on p.key_x = n.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) or exists (
        select 1 from old_rows o join sciscape_private.publications p on p.key_x = o.key_x
         where p.accepted_at is not null and sciscape_private.is_campaign_categories(p.metadata -> 'categories')
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    end if;
  elsif tg_table_name = 'block_events' then
    if exists (select 1 from new_rows where target_type in ('publication', 'key', 'account', 'domain_pattern')) then
      perform sciscape_private.refresh_campaign_graph();
    end if;
  elsif tg_table_name = 'account_claims' then
    if tg_op = 'INSERT' then
      if exists (
        select 1 from new_rows n
         where sciscape_private.account_blocked(n.account_type, n.account_id)
           and exists (select 1 from sciscape_private.publications p
                        where p.key_x = n.key_x and p.accepted_at is not null
                          and sciscape_private.is_campaign_categories(p.metadata -> 'categories'))
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    elsif tg_op = 'DELETE' then
      if exists (
        select 1 from old_rows o
         where sciscape_private.account_blocked(o.account_type, o.account_id)
           and exists (select 1 from sciscape_private.publications p
                        where p.key_x = o.key_x and p.accepted_at is not null
                          and sciscape_private.is_campaign_categories(p.metadata -> 'categories'))
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    else
      if exists (
        select 1 from new_rows n join old_rows o on o.id = n.id
         where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
      ) then
        perform sciscape_private.refresh_campaign_graph();
      end if;
    end if;
  else
    perform sciscape_private.refresh_campaign_graph();
  end if;
  return null;
end
$$;

create trigger z_campaign_graph_revocations_inserted after insert on sciscape_private.revocations
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_updated after update on sciscape_private.revocations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_deleted after delete on sciscape_private.revocations
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_revocations_truncated after truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_blocks_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_blocks_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_claims_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_claims_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

create trigger z_campaign_graph_editorial_changed after insert or truncate on sciscape_private.campaign_editorial_events
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_fields_changed after insert or update or delete or truncate on sciscape_private.campaign_fields
  for each statement execute function sciscape_private.campaign_graph_policy_changed();
create trigger z_campaign_graph_subjects_changed after insert or update or delete or truncate on sciscape_private.campaign_field_subjects
  for each statement execute function sciscape_private.campaign_graph_policy_changed();

select sciscape_private.refresh_campaign_graph();

-- 5. Point sciscape_catalog_v1.publications and search_catalog at citation_counts_cache.
create or replace view sciscape_catalog_v1.publications as
select p.id,
       p.public_key,
       p.title,
       p.abstract,
       p.categories,
       p.keywords,
       p.display,
       p.accepted_at,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.admission_claims ac
                   join sciscape_private.account_claims c on c.id = ac.claim_id
                  where ac.publication_id = p.id), '[]'::jsonb) as admission_accounts,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.current_account_claims c
                  where c.key_x = p.key_x), '[]'::jsonb) as current_accounts,
       (select max(c.checked_at) from sciscape_private.account_claims c where c.key_x = p.key_x) as association_checked_at,
       exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x) as revoked,
       coalesce((select jsonb_agg(l.descriptor order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as descriptors,
       coalesce((select jsonb_agg(jsonb_build_object('descriptor', l.descriptor, 'status', l.status,
                                                     'checked_at', l.last_checked_at) order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as source_status,
       p.search_text,
       coalesce((select cc.citing_publications from sciscape_private.citation_counts_cache cc
                  where cc.target_id = p.id), 0::bigint) as citing_publications,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '24 hours') as citing_publications_24h,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '48 hours') as citing_publications_48h,
       (select count(*) from sciscape_private.citation_edges e
         where e.target_id = p.id and e.source_accepted_at >= now() - interval '7 days') as citing_publications_7d,
       coalesce((select jsonb_agg(jsonb_build_object('account', jsonb_build_object('type', n.account_type, 'id', n.account_id),
                                                     'name', n.record ->> 'name') order by n.account_type, n.account_id)
                   from (select distinct on (c.account_type, c.account_id)
                                c.account_type, c.account_id, convert_from(c.claim, 'UTF8')::jsonb as record
                           from sciscape_private.account_claims c
                          where c.key_x = p.key_x
                            and c.invalidated_at is null
                            and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
                            and (c.expires_at > now()
                                 or exists (select 1 from sciscape_private.admission_claims ac
                                             where ac.publication_id = p.id and ac.claim_id = c.id))
                          order by c.account_type, c.account_id, (c.expires_at > now()) desc, c.checked_at desc, c.id desc) n
                  where n.record ->> 'name' is not null), '[]'::jsonb) as publisher_names,
       (select min(t.gen_time) from sciscape_private.timestamp_proofs t
         where t.signature_sha256 = sha256(p.signature)) as proven_at,
       p.upvotes,
       p.downvotes,
       p.vote_score,
       coalesce((select cc.citing_papers from sciscape_private.citation_counts_cache cc
                  where cc.target_id = p.id), 0::bigint) as citing_papers,
       p.id in (
         select e.source_id
           from sciscape_private.citation_edges e
          where e.target_id = any (array(
            select pub.id
              from sciscape_private.publications pub
              join sciscape_private.visible_catalog parent on parent.id = pub.id
             where pub.accepted_at is not null
               and not exists (select 1 from sciscape_private.revocations r where r.key_x = parent.key_x)
               and (pub.metadata -> 'categories' @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
                 or pub.metadata -> 'categories' @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb)
          ))
       ) as has_campaign_parent,
       greatest(p.accepted_at, (select cc.latest_paper_accepted_at from sciscape_private.citation_counts_cache cc
                                 where cc.target_id = p.id)) as campaign_activity_at
  from sciscape_catalog_v1.catalog_entries p;

create or replace function sciscape_private.search_catalog_unscoped(p jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           -- Retired sort names are aliases, not separate ranking modes.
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
           coalesce((p ->> 'papers_only')::boolean, false) as papers_only,
           -- Older workers send a domain ID on its own.
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count,
           not exists (
             select 1 from sciscape_private.citation_edges e
              where e.source_accepted_at > coalesce((p ->> 'asOf')::timestamptz, now())
           ) as citations_live
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), current_account_keys as materialized (
    -- Resolve current claims once per search using the same rules as the byline.
    select distinct c.key_x
      from args a
      join sciscape_private.current_account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (not a.papers_only or (
        not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
        and not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
        and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
        and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
      ))
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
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
    -- Normalize each text rank to [0, 1), then scale to a safe integer cursor.
    -- Scores depend only on this paper and query, never on other visible papers.
    select e.id, e.accepted_at,
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
    from eligible e
    join sciscape_private.visible_catalog visible on visible.id = e.id
    cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at
      from eligible e
      join sciscape_private.visible_catalog visible on visible.id = e.id
      where a.q is null and a.sort <> 'latest'
      offset 0
    ) n
    where a.q is null and a.sort <> 'latest'
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at from eligible e
      where (a.after_date is null or (e.accepted_at, e.id) < (a.after_date, a.after_id))
        -- Keep the visibility check inside the date-ordered index scan.
        and exists (
          select 1 from sciscape_private.visible_catalog visible where visible.id = e.id
          offset 0
        )
      order by e.accepted_at desc, e.id desc limit 21
    ) n
    where a.q is null and a.sort = 'latest'
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'cited' then case when a.citations_live then coalesce(cc.citing_publications, 0) else coalesce(c.n, 0) end
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join sciscape_private.citation_counts_cache cc on a.sort = 'cited' and a.citations_live and cc.target_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and not a.citations_live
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
      'sort_value', page.sort_value)
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$$;

create or replace function sciscape_private.search_catalog_scoped(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_scope text := lower(btrim(coalesce(p ->> 'campaign', '')));
  v_contributions_only boolean := coalesce((p ->> 'contributions_only')::boolean, false);
  v_papers_only boolean := coalesce((p ->> 'papers_only')::boolean, false);
  v_max_charters integer := greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500));
  v_is_field boolean := false;
  v_charter_ids text[] := '{}'::text[];
  v_subject_keys text[] := '{}'::text[];
  v_newest_ids text[];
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

    -- Use the same effective placements as the directory. A direct digest
    -- scope follows the campaign graph itself.
    with field_charters as materialized (
      select campaign_id from sciscape_private.effective_campaign_fields
      where field_slug = v_scope
    ), expanded as (
      select campaign_id as id from field_charters
      union
      select eq.alias_id
        from field_charters fc
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = fc.campaign_id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;

  elsif v_scope ~ '^[0-9a-f]{64}$' then
    v_charter_ids := sciscape_private.campaign_branch_charters(v_scope);

    if v_charter_ids is null then
      raise exception using errcode = 'P0002', message = 'unknown campaign scope';
    end if;
  else
    raise exception using errcode = 'P0002', message = 'unknown campaign scope';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) > v_max_charters then
    raise exception using errcode = '54000', message = 'campaign scope exceeds maximum reachable charters';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) = 0 and coalesce(cardinality(v_subject_keys), 0) = 0 then
    return '[]'::jsonb;
  end if;

  -- A common field usually fills a newest-first page near the start of
  -- the admission index. Try a bounded prefix, then use exact full membership
  -- for sparse fields, text queries, and alternate sorts.
  if v_is_field and cardinality(v_subject_keys) > 0
     and coalesce(p ->> 'sort', 'latest') = 'latest'
     and nullif(left(p ->> 'q', 300), '') is null
     and p ->> 'prefix' is null and p ->> 'scheme' is null and p ->> 'key' is null
     and p ->> 'account' is null and p ->> 'domain' is null
     and p ->> 'publisher' is null and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
     and coalesce((p #>> '{after,count}')::bigint, 0) = 0 then
    with recent as materialized (
      select pub.id, pub.accepted_at, pub.metadata -> 'categories' as categories
        from sciscape_private.publications pub
       where pub.accepted_at between coalesce((p ->> 'since')::timestamptz, '-infinity'::timestamptz)
         and least(coalesce((p ->> 'asOf')::timestamptz, now()),
                   coalesce((p #>> '{after,accepted_at}')::timestamptz, 'infinity'::timestamptz))
         and (p #>> '{after,accepted_at}' is null or
           (pub.accepted_at, pub.id) < ((p #>> '{after,accepted_at}')::timestamptz, p #>> '{after,id}'))
       order by pub.accepted_at desc, pub.id desc
       limit 256
    ), page as (
      select r.id, r.accepted_at
        from recent r
       where not sciscape_private.is_campaign_categories(r.categories)
         and (not v_papers_only or (
           not sciscape_private.is_workflow_categories(r.categories)
           and not coalesce(r.categories, '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
           and not sciscape_private.is_landscape_submission_categories(r.categories)
         ))
         and exists (select 1 from sciscape_private.visible_catalog v where v.id = r.id)
         and (
           exists (select 1 from sciscape_private.citation_edges e
                    where e.source_id = r.id and e.target_id = any(v_charter_ids))
           or (sciscape_private.category_match_keys(r.categories) && v_subject_keys and exists (
             select 1 from sciscape_private.campaign_subject_matches(r.categories) sm where sm.field_slug = v_scope
           ))
         )
       order by r.accepted_at desc, r.id desc
       limit 21
    )
    select array_agg(id order by accepted_at desc, id desc) into v_newest_ids from page;

    -- The prefix is safe only when it fills the page, including the lookahead.
    if cardinality(v_newest_ids) < 21 then
      v_newest_ids := null;
    end if;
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
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count,
           not exists (
             select 1 from sciscape_private.citation_edges e
              where e.source_accepted_at > coalesce((p ->> 'asOf')::timestamptz, now())
           ) as citations_live
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), current_account_keys as materialized (
    -- Resolve current claims once per search using the same rules as the byline.
    select distinct c.key_x
      from args a
      join sciscape_private.current_account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), campaign_hits as materialized (
    select e.source_id as id,
           array_agg(e.target_id order by e.target_id) as cited_ids
      from sciscape_private.citation_edges e
     where e.target_id = any(v_charter_ids)
       and (v_newest_ids is null or e.source_id = any(v_newest_ids))
       and not e.source_is_campaign
     group by e.source_id
  ), subject_candidates as materialized (
    -- The GIN index narrows the candidates. Resolve specificity once for
    -- each distinct category array, then join the results back to the papers.
    select pub.id, pub.metadata -> 'categories' as categories
      from sciscape_private.publications pub
     where cardinality(v_subject_keys) > 0
       and (v_newest_ids is null or pub.id = any(v_newest_ids))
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
       and (not v_papers_only or (
         not sciscape_private.is_workflow_categories(pub.metadata -> 'categories')
         and not coalesce(pub.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
         and not sciscape_private.is_landscape_submission_categories(pub.metadata -> 'categories')
       ))
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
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
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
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
      when 'cited' then case when a.citations_live then coalesce(cc.citing_publications, 0) else coalesce(c.n, 0) end
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join sciscape_private.citation_counts_cache cc on a.sort = 'cited' and a.citations_live and cc.target_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and not a.citations_live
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

-- RLS, operator policies, and strict privileges matching 90_access_grants.sql.
alter table sciscape_private.active_blocks_cache enable row level security;
create policy operator_read on sciscape_private.active_blocks_cache for select to sciscape_operator using (true);

alter table sciscape_private.vote_counts_cache enable row level security;
create policy operator_read on sciscape_private.vote_counts_cache for select to sciscape_operator using (true);

alter table sciscape_private.citation_counts_cache enable row level security;
create policy operator_read on sciscape_private.citation_counts_cache for select to sciscape_operator using (true);

alter table sciscape_private.effective_campaign_parents_cache enable row level security;
create policy operator_read on sciscape_private.effective_campaign_parents_cache for select to sciscape_operator using (true);

alter table sciscape_private.effective_campaign_fields_cache enable row level security;
create policy operator_read on sciscape_private.effective_campaign_fields_cache for select to sciscape_operator using (true);

revoke all on table
  sciscape_private.active_blocks_cache,
  sciscape_private.vote_counts_cache,
  sciscape_private.citation_counts_cache,
  sciscape_private.effective_campaign_parents_cache,
  sciscape_private.effective_campaign_fields_cache,
  sciscape_private.effective_campaign_parents_live,
  sciscape_private.effective_campaign_fields_live
from public, anon, authenticated, service_role;

grant select on table
  sciscape_private.active_blocks_cache,
  sciscape_private.vote_counts_cache,
  sciscape_private.citation_counts_cache,
  sciscape_private.effective_campaign_parents_cache,
  sciscape_private.effective_campaign_fields_cache,
  sciscape_private.effective_campaign_parents_live,
  sciscape_private.effective_campaign_fields_live
to sciscape_operator;

revoke all on function
  sciscape_private.refresh_active_blocks(),
  sciscape_private.sync_active_blocks_cache(),
  sciscape_private.refresh_vote_counts(text[]),
  sciscape_private.vote_counts_current_votes_changed(),
  sciscape_private.vote_counts_vote_claims_changed(),
  sciscape_private.vote_counts_keys_changed(),
  sciscape_private.vote_counts_blocks_changed(),
  sciscape_private.refresh_citation_counts(text[]),
  sciscape_private.citation_counts_edges_changed(),
  sciscape_private.refresh_campaign_graph(),
  sciscape_private.campaign_graph_publications_changed(),
  sciscape_private.campaign_graph_edges_changed(),
  sciscape_private.campaign_graph_policy_changed()
from public, anon, authenticated, service_role;
