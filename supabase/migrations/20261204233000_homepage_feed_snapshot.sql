-- Build the latest-publication page in the background.
set local lock_timeout = '3s';

-- A pending byline change applies only to snapshots containing that publisher.
create table sciscape_private.homepage_byline_dirty (
  key_x text collate "C" not null,
  transaction_id xid8 not null,
  primary key (key_x, transaction_id)
);

create table sciscape_private.homepage_feed_cache (
  singleton boolean primary key default true check (singleton),
  rows jsonb not null default '[]'::jsonb,
  publisher_keys text[] not null default '{}',
  updated_at timestamptz
);
comment on table sciscape_private.homepage_feed_cache is
  'Derived first page of the latest-publication feed. Rebuilt after restore.';
insert into sciscape_private.homepage_feed_cache (singleton) values (true);

create view sciscape_private.visible_homepage_feed_snapshot as
select c.rows, c.updated_at
  from sciscape_private.homepage_feed_cache c
 where c.singleton and c.updated_at > now() - interval '10 minutes'
   and not exists (
     select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'homepage_visibility'
   )
   and not exists (
     select 1 from sciscape_private.homepage_byline_dirty d where d.key_x = any(c.publisher_keys)
   );

create or replace function sciscape_private.invalidate_catalog_contributors()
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
  if tg_argv[0] = 'contributors_visibility' then
    if tg_argv[2] = 'homepage_byline' then
      insert into sciscape_private.homepage_byline_dirty (key_x, transaction_id)
      values (new.key_x, pg_current_xact_id()) on conflict do nothing;
    else
      insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
      values ('homepage_visibility', pg_current_xact_id()) on conflict do nothing;
    end if;
  end if;
  return null;
end
$$;

create or replace trigger contributors_claim_invalidated
  after update of invalidated_at, expires_at on sciscape_private.account_claims
  for each row when ((new.invalidated_at is not null and new.invalidated_at is distinct from old.invalidated_at)
                      or new.expires_at < old.expires_at)
  execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key', 'homepage_byline');

create or replace trigger contributors_revoked
  after insert on sciscape_private.revocations
  for each row execute function sciscape_private.invalidate_catalog_contributors('contributors_visibility', 'published_key', 'homepage_byline');

create function sciscape_private.invalidate_homepage_feed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('homepage_visibility', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

-- Publication cards also carry permitted archive locations.
create trigger homepage_sources_blocked
  after insert on sciscape_private.block_events
  for each row when (new.action = 'block' and new.target_type in ('source', 'source_host'))
  execute function sciscape_private.invalidate_homepage_feed();

create function sciscape_worker_v1.homepage_feed(p_updated_at timestamptz)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select rows from sciscape_private.visible_homepage_feed_snapshot where updated_at = p_updated_at
$$;

-- The default homepage checks visibility and snapshot generations on each
-- request. Global activity counts are only needed by the live catalog.
create function sciscape_worker_v1.cache_versions(p_homepage boolean)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when p_homepage then jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'contributors_snapshot_at', (select c.updated_at from sciscape_private.catalog_contributors_cache c where c.singleton),
    'contributors_snapshot_available', exists (select 1 from sciscape_private.visible_contributors_snapshot),
    'campaign_activity_snapshot_at', (select c.updated_at from sciscape_private.campaign_field_activity_cache c where c.singleton),
    'campaign_activity_snapshot_available', exists (select 1 from sciscape_private.visible_campaign_field_activity_snapshot),
    'homepage_feed_snapshot_at', (select c.updated_at from sciscape_private.homepage_feed_cache c where c.singleton),
    'homepage_feed_snapshot_available', exists (select 1 from sciscape_private.visible_homepage_feed_snapshot)
  ) else sciscape_private.cache_versions() end
$$;

create function sciscape_private.refresh_homepage_feed()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_started timestamptz;
  v_rows jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:homepage_feed', 0)) then
    return false;
  end if;
  v_started := clock_timestamp();
  if exists (select 1 from sciscape_private.visible_homepage_feed_snapshot
             where updated_at > v_started - interval '5 minutes') then
    return false;
  end if;

  -- A visibility change committed during the build leaves its marker behind.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'homepage_visibility'
  ), consumed_bylines as (
    delete from sciscape_private.homepage_byline_dirty
  )
  select sciscape_private.search_catalog_unscoped(jsonb_build_object(
    'sort', 'latest', 'papers_only', true, 'asOf', v_started
  )) into v_rows;

  update sciscape_private.homepage_feed_cache
     set rows = v_rows,
         publisher_keys = array(select distinct card #>> '{public_key,x}' from jsonb_array_elements(v_rows) card),
         updated_at = v_started
   where singleton;
  return true;
end
$$;

alter table sciscape_private.homepage_feed_cache enable row level security;
create policy operator_read on sciscape_private.homepage_feed_cache for select to sciscape_operator using (true);
alter table sciscape_private.homepage_byline_dirty enable row level security;
create policy operator_read on sciscape_private.homepage_byline_dirty for select to sciscape_operator using (true);
revoke all on sciscape_private.homepage_feed_cache, sciscape_private.homepage_byline_dirty, sciscape_private.visible_homepage_feed_snapshot
  from public, anon, authenticated, service_role;
grant select on sciscape_private.homepage_feed_cache, sciscape_private.homepage_byline_dirty, sciscape_private.visible_homepage_feed_snapshot to sciscape_operator;

revoke all on function sciscape_private.invalidate_homepage_feed(), sciscape_private.refresh_homepage_feed()
  from public, anon, authenticated, service_role;
revoke all on function sciscape_worker_v1.homepage_feed(timestamptz), sciscape_worker_v1.cache_versions(boolean)
  from public, anon, authenticated, service_role;
grant execute on function sciscape_worker_v1.homepage_feed(timestamptz), sciscape_worker_v1.cache_versions(boolean)
  to anon, authenticated, service_role;

alter table sciscape_private.catalog_snapshot_dirty
  drop constraint catalog_snapshot_dirty_snapshot_check,
  add constraint catalog_snapshot_dirty_snapshot_check
    check (snapshot in ('catalog', 'campaign_fields', 'contributors', 'contributors_visibility',
      'campaign_activity_visibility', 'homepage_visibility'));
