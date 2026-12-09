-- Hosted integration stubs: record the real cron commands and outbound calls.
-- Everything runs in a fresh migrated database; no network requests are made.
create schema cron;
create schema net;
create schema vault;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(jobname text, schedule text, command text)
returns bigint language sql as $$
  insert into cron.job values (jobname, schedule, command)
  on conflict (jobname) do update
    set schedule = excluded.schedule, command = excluded.command
  returning 1::bigint;
$$;
create function cron.unschedule(jobname text) returns boolean language sql as $$
  with removed as (delete from cron.job j where j.jobname = $1 returning 1)
  select exists (select 1 from removed);
$$;
create table net.calls (url text, headers jsonb, body jsonb, timeout_milliseconds integer);
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
returns bigint language sql volatile as $$
  insert into net.calls values (url, headers, body, timeout_milliseconds)
  returning 1::bigint;
$$;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
insert into vault.decrypted_secrets values
  ('sciscape_functions_url', 'https://example.invalid/functions/v1'),
  ('sciscape_cron_secret', 'test-only-secret');

\i :schedules_file

do $$
declare
  worker record;
  scenario record;
  command text;
  before_jobs jsonb;
  after_jobs jsonb;
  activity_updated_at timestamptz;
  calls bigint;
begin
  if (select count(*) from cron.job) <> 9
     or not exists (select 1 from cron.job where jobname = 'sciscape-maintenance' and schedule = '17 * * * *') then
    raise exception 'expected nine schedules, including hourly maintenance';
  end if;

  select j.command into strict command from cron.job j
    where j.jobname = 'sciscape-catalog-totals' and j.schedule = '1-59/2 * * * *';
  -- Execute the production command and check it refreshes only when due/dirty.
  update sciscape_private.catalog_totals_cache set updated_at = null;
  insert into sciscape_private.catalog_snapshot_dirty values ('catalog', pg_current_xact_id()) on conflict do nothing;
  execute command;
  if exists (select 1 from sciscape_private.catalog_totals_cache
             where updated_at is null) or exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog') then
    raise exception 'totals cron did not refresh a dirty snapshot';
  end if;
  insert into sciscape_private.catalog_snapshot_dirty values ('catalog', pg_current_xact_id());
  execute command;
  if not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog') then
    raise exception 'totals cron bypassed the five-minute limit';
  end if;

  select j.command into strict command from cron.job j
    where j.jobname = 'sciscape-catalog-contributors' and j.schedule = '*/2 * * * *';
  update sciscape_private.catalog_contributors_cache set updated_at = null;
  insert into sciscape_private.catalog_snapshot_dirty values ('contributors', pg_current_xact_id()) on conflict do nothing;
  execute command;
  if exists (select 1 from sciscape_private.catalog_contributors_cache where updated_at is null)
     or exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'contributors') then
    raise exception 'contributors cron did not refresh a dirty snapshot';
  end if;

  select j.command into strict command from cron.job j
    where j.jobname = 'sciscape-campaign-field-totals' and j.schedule = '1-59/2 * * * *';
  update sciscape_private.campaign_field_totals_cache set updated_at = null;
  insert into sciscape_private.catalog_snapshot_dirty values ('campaign_fields', pg_current_xact_id()) on conflict do nothing;
  execute command;
  if exists (select 1 from sciscape_private.campaign_field_totals_cache
             where updated_at is null) or exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields') then
    raise exception 'field totals cron did not refresh a dirty snapshot';
  end if;

  select j.command into strict command from cron.job j
    where j.jobname = 'sciscape-campaign-field-activity' and j.schedule = '*/2 * * * *';
  execute command;
  if sciscape_worker_v1.campaign_field_activity(5) is distinct from '{"hours":24,"fields":[],"active_fields":[]}'::jsonb then
    raise exception 'field activity cron did not initialize the rolling snapshot';
  end if;
  select updated_at into strict activity_updated_at from sciscape_private.campaign_field_activity_cache;
  execute command;
  if (select updated_at from sciscape_private.campaign_field_activity_cache) is distinct from activity_updated_at then
    raise exception 'ordinary field activity cron bypassed the five-minute interval';
  end if;
  insert into sciscape_private.catalog_snapshot_dirty values ('campaign_activity_visibility', pg_current_xact_id());
  execute command;
  if (select updated_at from sciscape_private.campaign_field_activity_cache) <= activity_updated_at
     or sciscape_worker_v1.campaign_field_activity(5) is null then
    raise exception 'field activity cron did not refresh a withdrawn snapshot';
  end if;

  select j.command into strict command from cron.job j
    where j.jobname = 'sciscape-homepage-feed' and j.schedule = '* * * * *';
  update sciscape_private.homepage_feed_cache set updated_at = null;
  execute command;
  if (select sciscape_worker_v1.homepage_feed(updated_at) from sciscape_private.homepage_feed_cache)
     is distinct from '[]'::jsonb then
    raise exception 'homepage cron did not initialize its feed';
  end if;

  select j.command into strict command from cron.job j where j.jobname = 'sciscape-search-vector-backfill';
  execute command;
  if exists (select 1 from cron.job where jobname = 'sciscape-search-vector-backfill') then
    raise exception 'completed search backfill did not unregister itself';
  end if;

  for worker in select * from (values
    ('timestamp', 'source_recheck', 'sciscape-timestamp-jobs', 'timestamp-jobs', '* * * * *'),
    ('source_recheck', 'timestamp', 'sciscape-source-recheck', 'source-recheck', '*/5 * * * *')
  ) as w(kind, other_kind, jobname, endpoint, schedule)
  loop
    select j.command into strict command from cron.job j
      where j.jobname = worker.jobname and j.schedule = worker.schedule;

    for scenario in select * from (values
      -- label, state, due offset, lease offset, attempts, row count, other kind, expected calls
      ('empty queue',          'pending',   '-1 hour', null,        0, 0, false, 0),
      ('other kind only',      'pending',   '-1 hour', null,        0, 1, true,  0),
      ('future pending',       'pending',    '1 hour', null,        0, 1, false, 0),
      ('retry backoff',        'pending',    '1 hour', null,        2, 1, false, 0),
      ('active lease',         'running',   '-1 hour', '1 hour',    1, 1, false, 0),
      ('succeeded',            'succeeded', '-1 hour', null,        1, 1, false, 0),
      ('dead',                 'dead',      '-1 hour', null,        3, 1, false, 0),
      ('due boundary',         'pending',   '0 seconds', null,      0, 1, false, 1),
      ('due retry',            'pending',   '-1 hour', null,        2, 1, false, 1),
      ('many due jobs',        'pending',   '-1 hour', null,        0, 5, false, 1),
      ('lease boundary',       'running',    '1 hour', '0 seconds', 1, 1, false, 1),
      ('expired lease',        'running',    '1 hour', '-1 hour',   1, 1, false, 1),
      ('expired final attempt','running',    '1 hour', '-1 hour',   3, 1, false, 1)
    ) as s(label, state, due_offset, lease_offset, attempts, rows, other_kind, expected)
    loop
      truncate sciscape_private.jobs, net.calls;
      insert into sciscape_private.jobs (
        kind, work_key, state, attempts, max_attempts,
        next_attempt_at, lease_token, lease_expires_at
      ) select
        case when scenario.other_kind then worker.other_kind else worker.kind end,
        'test:' || n, scenario.state, scenario.attempts, 3,
        now() + scenario.due_offset::interval,
        case when scenario.state = 'running' then gen_random_uuid() end,
        now() + scenario.lease_offset::interval
      from generate_series(1, scenario.rows) n;

      select jsonb_agg(to_jsonb(j) order by id) into before_jobs from sciscape_private.jobs j;
      execute command;
      select jsonb_agg(to_jsonb(j) order by id) into after_jobs from sciscape_private.jobs j;
      if before_jobs is distinct from after_jobs then
        raise exception '% / %: gate modified jobs', worker.kind, scenario.label;
      end if;
      select count(*) into calls from net.calls;
      if calls <> scenario.expected then
        raise exception '% / %: expected % HTTP calls, got %',
          worker.kind, scenario.label, scenario.expected, calls;
      end if;
      if exists (select 1 from net.calls where
        url is distinct from 'https://example.invalid/functions/v1/' || worker.endpoint
        or headers is distinct from jsonb_build_object(
          'Content-Type', 'application/json', 'X-Sciscape-Cron-Secret', 'test-only-secret')
        or body is distinct from '{}'::jsonb or timeout_milliseconds is distinct from 55000
      ) then
        raise exception '% / %: incorrect HTTP request', worker.kind, scenario.label;
      end if;

      -- The real worker claim operation must still clean up exhausted leases.
      if scenario.label = 'expired final attempt' then
        perform * from sciscape_private.claim_jobs(worker.kind);
        if exists (select 1 from sciscape_private.jobs where state <> 'dead') then
          raise exception '%: expired final attempt was not marked dead', worker.kind;
        end if;
        truncate net.calls;
        execute command;
        if exists (select 1 from net.calls) then
          raise exception '%: worker invoked after exhausted lease cleanup', worker.kind;
        end if;
      end if;
    end loop;
  end loop;
end
$$;
