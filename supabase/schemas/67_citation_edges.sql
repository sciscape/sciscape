-- One pair per public citing source and raw target digest, including targets
-- that have yet to be admitted. Canonical campaign relationships are independent.
create table sciscape_private.citation_edges (
  target_id text collate "C" not null,
  source_id text collate "C" not null,
  source_accepted_at timestamptz not null,
  source_is_campaign boolean not null,
  source_is_workflow boolean not null,
  source_is_campaign_update boolean not null,
  source_is_paper boolean generated always as (not source_is_campaign and not source_is_workflow and not source_is_campaign_update) stored,
  primary key (target_id, source_id)
);
comment on table sciscape_private.citation_edges is
  'Derived: distinct citing pairs whose source is in visible_catalog. Rebuilt after restore by refresh_citation_edges(null).';

create index citation_edges_source on sciscape_private.citation_edges (source_id, target_id);
create index citation_edges_target_time on sciscape_private.citation_edges (target_id, source_accepted_at desc, source_id desc);
create index citation_edges_target_papers on sciscape_private.citation_edges (target_id, source_accepted_at desc, source_id desc) where source_is_paper;
create index citation_edges_source_accepted on sciscape_private.citation_edges (source_accepted_at desc);

-- Acquire the policy lock before modifying citation sources or visibility.
-- Source writes share the lock; blocks and clears change eligibility exclusively.
create function sciscape_private.lock_citation_edge_policy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'block_events' or tg_op = 'TRUNCATE' then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  else
    perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
  end if;
  return null;
end
$$;

create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.citations
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or update or delete or truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.lock_citation_edge_policy();
create trigger citation_edges_policy before insert or truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.lock_citation_edge_policy();

-- Reconcile outgoing edges for changed sources. Callers hold the policy lock.
-- Serialize writes to the same source before reading its visibility and citations.
-- Null is reserved for bulk rebuilds and uses exclusive policy coordination.
create function sciscape_private.refresh_citation_edges(p_sources text[])
returns void
language plpgsql
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
begin
  if cardinality(p_sources) = 0 then
    return;
  end if;
  if p_sources is null then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  else
    -- NO KEY UPDATE is compatible with foreign key checks on citations.
    perform p.id from sciscape_private.publications p
     where p.id = any(p_sources) order by p.id for no key update;
  end if;
  if p_sources is not null and not exists (
    select 1 from sciscape_private.citations c
     where c.source_id = any(p_sources) and c.target_key like 'sci:sha256:%'
  ) then
    -- Admissions with no digest citations need no source visibility lookup.
    -- This also removes stale edges when a source loses its final citation.
    delete from sciscape_private.citation_edges e where e.source_id = any(p_sources);
    return;
  end if;

  with sources as materialized (
    select v.id, v.accepted_at,
           (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb) as is_campaign,
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb as is_workflow,
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb as is_campaign_update
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where p_sources is null or v.id = any(p_sources)
  ), fresh as materialized (
    select distinct substr(c.target_key, 12) as target_id, s.id as source_id,
           s.accepted_at, s.is_campaign, s.is_workflow, s.is_campaign_update
      from sources s
      join sciscape_private.citations c on c.source_id = s.id
     where c.target_key like 'sci:sha256:%'
  ), removed as (
    delete from sciscape_private.citation_edges e
     where (p_sources is null or e.source_id = any(p_sources))
       and not exists (select 1 from fresh f where f.target_id = e.target_id and f.source_id = e.source_id)
  )
  insert into sciscape_private.citation_edges as e (target_id, source_id, source_accepted_at, source_is_campaign, source_is_workflow, source_is_campaign_update)
  select f.target_id, f.source_id, f.accepted_at, f.is_campaign, f.is_workflow, f.is_campaign_update
    from fresh f
   where not exists (select 1 from sciscape_private.citation_edges o
                      where o.target_id = f.target_id and o.source_id = f.source_id
                        and (o.source_accepted_at, o.source_is_campaign, o.source_is_workflow, o.source_is_campaign_update)
                            = (f.accepted_at, f.is_campaign, f.is_workflow, f.is_campaign_update))
  on conflict (target_id, source_id) do update
     set source_accepted_at = excluded.source_accepted_at,
         source_is_campaign = excluded.source_is_campaign,
         source_is_workflow = excluded.source_is_workflow,
         source_is_campaign_update = excluded.source_is_campaign_update
   where (e.source_accepted_at, e.source_is_campaign, e.source_is_workflow, e.source_is_campaign_update)
         is distinct from (excluded.source_accepted_at, excluded.source_is_campaign, excluded.source_is_workflow, excluded.source_is_campaign_update);
end
$$;

create function sciscape_private.citation_edges_publications_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(n.id) into v_ids from new_rows n where n.accepted_at is not null;
  elsif tg_op = 'DELETE' then
    select array_agg(o.id) into v_ids from old_rows o where o.accepted_at is not null;
  else
    select array_agg(n.id) into v_ids
      from new_rows n join old_rows o on o.id = n.id
     where (n.accepted_at, n.key_x, n.metadata) is distinct from (o.accepted_at, o.key_x, o.metadata);
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.publications
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();
create trigger citation_edges_updated after update on sciscape_private.publications
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();
create trigger citation_edges_deleted after delete on sciscape_private.publications
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_publications_changed();

create function sciscape_private.citation_edges_citations_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct n.source_id) into v_ids from new_rows n where n.target_key like 'sci:sha256:%';
  elsif tg_op = 'DELETE' then
    select array_agg(distinct o.source_id) into v_ids from old_rows o where o.target_key like 'sci:sha256:%';
  else
    -- A relation/description update cannot change an edge. Compare signed
    -- pairs, so a statement that leaves citation membership unchanged skips it.
    with added as (
      select source_id, target_key from new_rows
      except
      select source_id, target_key from old_rows
    ), removed as (
      select source_id, target_key from old_rows
      except
      select source_id, target_key from new_rows
    )
    select array_agg(distinct source_id) into v_ids
      from (select * from added union all select * from removed) changes
     where target_key like 'sci:sha256:%';
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.citations
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();
create trigger citation_edges_updated after update on sciscape_private.citations
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();
create trigger citation_edges_deleted after delete on sciscape_private.citations
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_citations_changed();

-- A retained claim hides its key only when its account is blocked, so routine
-- claim checks and claims of unblocked accounts refresh nothing.
create function sciscape_private.citation_edges_claims_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'INSERT' then
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select n.key_x from new_rows n where sciscape_private.account_blocked(n.account_type, n.account_id));
  elsif tg_op = 'DELETE' then
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select o.key_x from old_rows o where sciscape_private.account_blocked(o.account_type, o.account_id));
  else
    -- Old and new versions of rows whose key or account changed.
    with moved as (
      select n.key_x, n.account_type, n.account_id
        from new_rows n join old_rows o on o.id = n.id
       where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
      union all
      select o.key_x, o.account_type, o.account_id
        from new_rows n join old_rows o on o.id = n.id
       where (o.key_x, o.account_type, o.account_id) is distinct from (n.key_x, n.account_type, n.account_id)
    )
    select array_agg(p.id) into v_ids
      from sciscape_private.publications p
     where p.accepted_at is not null
       and p.key_x in (select m.key_x from moved m where sciscape_private.account_blocked(m.account_type, m.account_id));
  end if;
  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.account_claims
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();
create trigger citation_edges_updated after update on sciscape_private.account_claims
  referencing old table as old_rows new table as new_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();
create trigger citation_edges_deleted after delete on sciscape_private.account_claims
  referencing old table as old_rows
  for each statement execute function sciscape_private.citation_edges_claims_changed();

-- Re-evaluate only sources that the changed publication, key or account
-- policy could affect. The live visibility rule handles overlapping blocks.
create function sciscape_private.citation_edges_blocks_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids text[];
begin
  if tg_op = 'TRUNCATE' then
    perform sciscape_private.refresh_citation_edges(null);
    return null;
  end if;

  with changed_keys as (
    select b.target_value as key_x from new_rows b where b.target_type = 'key'
    union
    select c.key_x
      from sciscape_private.account_claims c
      join new_rows b on b.target_type = 'account' and b.target_value = c.account_type || ':' || c.account_id
    union
    select c.key_x
      from sciscape_private.account_claims c
      join new_rows b on b.target_type = 'domain_pattern' and c.account_type = 'domain'
                     and right(c.account_id, length(b.target_value) - 1) = substr(b.target_value, 2)
  ), changed_sources as (
    select b.target_value as id from new_rows b where b.target_type = 'publication'
    union
    select p.id from sciscape_private.publications p join changed_keys k on k.key_x = p.key_x
     where p.accepted_at is not null
  )
  select array_agg(id) into v_ids from changed_sources;

  if v_ids is not null then
    perform sciscape_private.refresh_citation_edges(v_ids);
  end if;
  return null;
end
$$;

create trigger citation_edges_inserted after insert on sciscape_private.block_events
  referencing new table as new_rows
  for each statement execute function sciscape_private.citation_edges_blocks_changed();
create trigger citation_edges_truncated after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.citation_edges_blocks_changed();

-- Bulk removal of sources, claims or citations has no transition table.
create function sciscape_private.citation_edges_sources_truncated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'account_claims' then
    perform sciscape_private.refresh_citation_edges(null);
  else
    delete from sciscape_private.citation_edges;
  end if;
  return null;
end
$$;

create trigger citation_edges_truncated after truncate on sciscape_private.publications
  for each statement execute function sciscape_private.citation_edges_sources_truncated();
create trigger citation_edges_truncated after truncate on sciscape_private.citations
  for each statement execute function sciscape_private.citation_edges_sources_truncated();
create trigger citation_edges_truncated after truncate on sciscape_private.account_claims
  for each statement execute function sciscape_private.citation_edges_sources_truncated();

-- Precomputed per-target citation totals and latest citing paper time,
-- maintained incrementally from citation_edges so reads avoid per-row counts.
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
