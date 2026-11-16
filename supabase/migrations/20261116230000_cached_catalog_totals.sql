-- One shared snapshot for the homepage and catalog API. Public reads never
-- aggregate the catalog or initiate a refresh.
create table sciscape_private.catalog_totals_cache (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 1,
  refreshed_revision bigint not null default 0,
  publications bigint not null default 0,
  citations bigint not null default 0,
  updated_at timestamptz
);
comment on table sciscape_private.catalog_totals_cache is
  'Derived singleton snapshot; dirty when revision differs from refreshed_revision. Rebuilt after restore.';
insert into sciscape_private.catalog_totals_cache (singleton) values (true);

-- Transactional revisions preserve invalidations committed during a refresh.
-- Statement triggers coalesce bulk publication/citation writes into one increment.
create function sciscape_private.invalidate_catalog_totals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.catalog_totals_cache set revision = revision + 1 where singleton;
  return null;
end
$$;

create trigger catalog_totals_changed
  after insert or delete or truncate or update of accepted_at, key_x on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after insert or delete or truncate or update of source_id, target_key on sciscape_private.citations
  for each statement execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after insert or truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.invalidate_catalog_totals();
-- Retained associations can hide a key through an account/domain block. Routine
-- claim checks, expiry, revocations, votes and timestamp proofs do not affect totals.
-- INSERT statement triggers also fire for ON CONFLICT updates. Use an actual
-- inserted-row trigger here so rechecking an existing claim stays clean.
create trigger catalog_totals_claim_inserted
  after insert on sciscape_private.account_claims
  for each row execute function sciscape_private.invalidate_catalog_totals();
create trigger catalog_totals_changed
  after delete or truncate or update of key_x, account_type, account_id on sciscape_private.account_claims
  for each statement execute function sciscape_private.invalidate_catalog_totals();

create function sciscape_private.refresh_catalog_totals()
returns boolean
language plpgsql
security definer
set search_path = ''
-- Only the single background refresh gets this budget, never public queries.
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.catalog_totals_cache%rowtype;
  v_revision bigint;
  v_publications bigint;
  v_citations bigint;
  v_started timestamptz;
begin
  -- Competing refreshes skip immediately; readers keep the previous snapshot.
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_totals', 0)) then
    return false;
  end if;
  select * into strict v_cache from sciscape_private.catalog_totals_cache where singleton;
  if v_cache.revision = v_cache.refreshed_revision
     or v_cache.updated_at > clock_timestamp() - interval '5 minutes' then
    return false;
  end if;

  v_started := clock_timestamp();
  -- Read the revision and both counts in ONE MVCC snapshot. Do not hold the
  -- cache row lock while counting: submissions may continue to invalidate it.
  select cache.revision,
         (select count(*) from sciscape_private.visible_catalog),
         (select count(*) from (select distinct c.source_id, c.target_key
                                  from sciscape_private.citations c
                                  join sciscape_private.visible_catalog v on v.id = c.source_id) d)
    into v_revision, v_publications, v_citations
    from sciscape_private.catalog_totals_cache cache where singleton;
  update sciscape_private.catalog_totals_cache
     set publications = v_publications, citations = v_citations,
         refreshed_revision = v_revision, updated_at = v_started
   where singleton;
  return true;
end
$$;

-- Populate once during migration so the first public read has real counts.
select sciscape_private.refresh_catalog_totals();

create or replace view sciscape_catalog_v1.totals with (security_barrier = true) as
select publications, citations, updated_at from sciscape_private.catalog_totals_cache;
comment on view sciscape_catalog_v1.totals is
  'Shared snapshot of public catalog entries and distinct citation pairs. Refreshed when dirty, at most once per five minutes; updated_at is the snapshot time.';


alter table sciscape_private.catalog_totals_cache enable row level security;
create policy operator_read on sciscape_private.catalog_totals_cache for select to sciscape_operator using (true);

revoke all on sciscape_private.catalog_totals_cache from public, anon, authenticated, service_role;
revoke all on function sciscape_private.invalidate_catalog_totals(), sciscape_private.refresh_catalog_totals()
  from public, anon, authenticated, service_role;
grant select on sciscape_private.catalog_totals_cache to sciscape_operator;
