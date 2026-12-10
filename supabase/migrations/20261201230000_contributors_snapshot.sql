-- Build a shared background snapshot for the public contributor directory.
alter table sciscape_private.catalog_snapshot_dirty
  drop constraint catalog_snapshot_dirty_snapshot_check,
  add constraint catalog_snapshot_dirty_snapshot_check check (snapshot in ('catalog', 'campaign_fields', 'contributors', 'contributors_visibility'));

-- Keep the directory in one row so a read never aggregates the catalog.
create table sciscape_private.catalog_contributors_cache (
  singleton boolean primary key default true check (singleton),
  contributors jsonb not null default '[]'::jsonb,
  updated_at timestamptz,
  next_expiry timestamptz
);
comment on table sciscape_private.catalog_contributors_cache is
  'Derived directory of public publisher accounts. Rebuilt after restore.';
insert into sciscape_private.catalog_contributors_cache (singleton) values (true);

-- Removals and invalidations can hide accounts or display names. Hide the old
-- directory immediately and let the next refresh publish the updated list.
create view sciscape_private.visible_contributors_snapshot as
select c.contributors, c.updated_at
  from sciscape_private.catalog_contributors_cache c
 where c.singleton and c.updated_at is not null
   and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors_visibility');

create function sciscape_private.invalidate_catalog_contributors()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Per-key claim and revocation events can affect contributors only when
  -- the key already has an admitted publication. The key index bounds this read.
  if tg_argv[1] = 'published_key' then
    if not exists (
      select 1 from sciscape_private.publications p
       where p.key_x = new.key_x and p.accepted_at is not null
    ) then
      return null;
    end if;
  end if;

  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values (coalesce(tg_argv[0], 'contributors'), pg_current_xact_id())
  on conflict do nothing;
  return null;
end
$$;

create trigger contributors_changed
  after insert or update of accepted_at, key_x, metadata on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after delete or truncate on sciscape_private.publications
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_publication_changed
  after update of accepted_at, key_x, metadata on sciscape_private.publications
  for each row when (old.accepted_at is not null and
    (new.accepted_at is null or new.key_x is distinct from old.key_x or
      (new.metadata -> 'categories') is distinct from (old.metadata -> 'categories')))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

create trigger contributors_changed
  after insert on sciscape_private.admission_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after update or delete or truncate on sciscape_private.admission_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

create trigger contributors_changed
  after insert or update of checked_at, invalidated_at, expires_at on sciscape_private.account_claims
  for each row execute function sciscape_private.invalidate_catalog_contributors('contributors', 'published_key');
create trigger contributors_removed
  after delete or truncate or update of key_x, account_type, account_id, claim on sciscape_private.account_claims
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
-- A raw history import can attach an account that is already blocked.
create trigger contributors_blocked_claim_inserted
  after insert on sciscape_private.account_claims
  for each row when (sciscape_private.account_blocked(new.account_type, new.account_id))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key');
create trigger contributors_claim_invalidated
  after update of invalidated_at, expires_at on sciscape_private.account_claims
  for each row when ((new.invalidated_at is not null and new.invalidated_at is distinct from old.invalidated_at)
                      or new.expires_at < old.expires_at)
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key');

create trigger contributors_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_unblocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'clear' and new.target_type in ('publication', 'key', 'account', 'domain_pattern'))
  execute function sciscape_private.invalidate_catalog_contributors();
create trigger contributors_removed
  after truncate on sciscape_private.block_events
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');
create trigger contributors_revoked
  after insert on sciscape_private.revocations
  for each row execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key');
create trigger contributors_changed
  after update or delete or truncate on sciscape_private.revocations
  for each statement execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility');

-- Unique publisher accounts across the paper catalog, independent of feed filters.
create function sciscape_private.compute_catalog_contributors()
returns table (contributors jsonb, next_expiry timestamptz)
language sql stable security definer set search_path = ''
as $$
  with papers as materialized (
    select v.id, v.key_x
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where not sciscape_private.is_campaign_categories(p.metadata -> 'categories')
       and not sciscape_private.is_workflow_categories(p.metadata -> 'categories')
       and not coalesce(p.metadata -> 'categories', '[]'::jsonb)
         @> '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
       and not sciscape_private.is_landscape_submission_categories(p.metadata -> 'categories')
  ), current_claims as materialized (
    select c.id, c.expires_at from sciscape_private.current_account_claims c
     where c.key_x in (select key_x from papers) and c.account_type in ('domain', 'github', 'huggingface')
  ), claims as (
    select id from current_claims
    union
    select ac.claim_id from sciscape_private.admission_claims ac
      join papers p on p.id = ac.publication_id
  ), names as (
    select c.*,
           case when c.invalidated_at is null
                     and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
                then nullif(convert_from(c.claim, 'UTF8')::jsonb ->> 'name', '') end as name
      from claims s join sciscape_private.account_claims c on c.id = s.id
     where c.account_type in ('domain', 'github', 'huggingface')
  ), publishers as (
    select distinct on (account_type, account_id) account_type, account_id, name
      from names
     order by account_type, account_id, (name is not null) desc,
              (expires_at > now()) desc, checked_at desc, id desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'account', jsonb_build_object('type', account_type, 'id', account_id), 'name', name
  ) order by lower(coalesce(name, account_id)), account_type, account_id), '[]'::jsonb),
    (select min(expires_at) from current_claims)
  from publishers
$$;

create function sciscape_private.refresh_catalog_contributors()
returns boolean
language plpgsql
security definer
set search_path = ''
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.catalog_contributors_cache%rowtype;
  v_contributors jsonb;
  v_next_expiry timestamptz;
  v_started timestamptz := clock_timestamp();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_contributors', 0)) then
    return false;
  end if;

  select * into strict v_cache from sciscape_private.catalog_contributors_cache where singleton;
  if v_cache.updated_at is not null
     and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors_visibility')
     and (v_cache.updated_at > v_started - interval '5 minutes'
          or ((v_cache.next_expiry is null or v_cache.next_expiry > now())
              and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors'))) then
    return false;
  end if;

  -- Consume markers in the same database snapshot as the aggregation.
  -- Changes committed during the refresh leave their markers for the next run.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty
     where snapshot in ('contributors', 'contributors_visibility')
  )
  select c.contributors, c.next_expiry into v_contributors, v_next_expiry
    from sciscape_private.compute_catalog_contributors() c;

  update sciscape_private.catalog_contributors_cache
     set contributors = v_contributors, updated_at = v_started, next_expiry = v_next_expiry
   where singleton;
  return true;
end
$$;

select sciscape_private.refresh_catalog_contributors();

-- PostgREST receives the full sorted list as one JSON value. Null means the
-- previous result has been withdrawn and the next background refresh is due.
create or replace function sciscape_worker_v1.catalog_contributors()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select contributors from sciscape_private.visible_contributors_snapshot
$$;

comment on function sciscape_worker_v1.catalog_contributors() is
  'Snapshot of distinct current or admission publisher accounts with public research papers; null while a visibility refresh is pending.';

create or replace function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c),
    'vote_event_count', (select count(*) from sciscape_private.vote_events),
    'vote_claim_count', (select count(*) from sciscape_private.vote_claims),
    'latest_claim_invalidation_at', (select max(c.invalidated_at) from sciscape_private.account_claims c),
    'latest_timestamp_proof_id', coalesce((select max(t.id) from sciscape_private.timestamp_proofs t), 0),
    'latest_campaign_event_id', coalesce((select max(e.id) from sciscape_private.campaign_editorial_events e), 0),
    'latest_campaign_field_at', (select max(f.updated_at) from sciscape_private.campaign_fields f),
    -- Keep the generation in the cache key even while its list is unavailable.
    'contributors_snapshot_at', (select c.updated_at from sciscape_private.catalog_contributors_cache c where c.singleton),
    'contributors_snapshot_available', exists (select 1 from sciscape_private.visible_contributors_snapshot))
$$;

alter table sciscape_private.catalog_contributors_cache enable row level security;
create policy operator_read on sciscape_private.catalog_contributors_cache for select to sciscape_operator using (true);
revoke all on sciscape_private.catalog_contributors_cache, sciscape_private.visible_contributors_snapshot
  from public, anon, authenticated, service_role;
grant select on sciscape_private.catalog_contributors_cache, sciscape_private.visible_contributors_snapshot to sciscape_operator;

revoke all on function sciscape_private.invalidate_catalog_contributors(),
  sciscape_private.compute_catalog_contributors(), sciscape_private.refresh_catalog_contributors()
  from public, anon, authenticated, service_role;
