-- Supabase Cron schedules for the scheduled Edge Functions and database
-- maintenance. Applied by `ops/deploy/deploy.sh ENV cron`; idempotent.
--
-- Enables the hosted pg_cron, pg_net, and Vault integrations idempotently. The cron secret is stored in Vault, never in Git.
-- psql variables: functions_url, cron_secret.

-- Even CREATE EXTENSION IF NOT EXISTS runs hosted DDL hooks. Re-running the
-- pg_cron permission hook can fail on dependent grants. Skip the statement
-- entirely when installed, and leave managed extension privileges to Supabase.
do $extensions$
begin
  if not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    create extension pg_cron with schema pg_catalog;
  end if;
  if not exists (select 1 from pg_catalog.pg_extension where extname = 'pg_net') then
    create extension pg_net with schema extensions;
  end if;
  if not exists (select 1 from pg_catalog.pg_extension where extname = 'supabase_vault') then
    create extension supabase_vault;
  end if;
end
$extensions$;

select set_config('sciscape.functions_url', :'functions_url', false) as ignored \gset
\unset ignored
select set_config('sciscape.cron_secret', :'cron_secret', false) as ignored \gset
\unset ignored

do $$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'sciscape_cron_secret';
  if v_id is null then
    perform vault.create_secret(current_setting('sciscape.cron_secret'), 'sciscape_cron_secret');
  else
    perform vault.update_secret(v_id, current_setting('sciscape.cron_secret'));
  end if;
  select id into v_id from vault.secrets where name = 'sciscape_functions_url';
  if v_id is null then
    perform vault.create_secret(current_setting('sciscape.functions_url'), 'sciscape_functions_url');
  else
    perform vault.update_secret(v_id, current_setting('sciscape.functions_url'));
  end if;
end
$$;

select set_config('sciscape.cron_secret', '', false);

-- Timestamp jobs: every minute. The function paces FreeTSA requests through
-- sciscape_private.rate_limit_take('tsa:freetsa.org', 1000).
-- Only invoke workers for due work or expired leases (including final-attempt
-- leases that claim_jobs must mark dead). Workers still own claiming/locking.
select cron.schedule('sciscape-timestamp-jobs', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sciscape_functions_url') || '/timestamp-jobs',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Sciscape-Cron-Secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sciscape_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
  where exists (
    select 1 from sciscape_private.jobs j
    where j.kind = 'timestamp'
      and ((j.state = 'pending' and j.next_attempt_at <= now())
        or (j.state = 'running' and j.lease_expires_at <= now()))
  )
$job$);

-- Source rechecks (reports and periodic rechecks): every 5 minutes.
select cron.schedule('sciscape-source-recheck', '*/5 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sciscape_functions_url') || '/source-recheck',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Sciscape-Cron-Secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sciscape_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000)
  where exists (
    select 1 from sciscape_private.jobs j
    where j.kind = 'source_recheck'
      and ((j.state = 'pending' and j.next_attempt_at <= now())
        or (j.state = 'running' and j.lease_expires_at <= now()))
  )
$job$);

-- Maintenance: prune idle rate-limit buckets, schedule weekly source rechecks.
select cron.schedule('sciscape-maintenance', '17 * * * *', $job$
  select sciscape_private.rate_limit_prune('1 hour');
  select sciscape_private.schedule_source_rechecks('7 days', 500);
$job$);

-- Staggered 2-minute ticks avoid waking all snapshot jobs at the same second;
-- each function skips clean snapshots and enforces a 5-minute cooldown internally.
select cron.schedule('sciscape-catalog-totals', '1-59/2 * * * *', $job$
  select sciscape_private.refresh_catalog_totals();
$job$);

-- Match the totals schedule while keeping directory failures isolated.
select cron.schedule('sciscape-catalog-contributors', '*/2 * * * *', $job$
  select sciscape_private.refresh_catalog_contributors();
$job$);

-- Field totals have their own refresh so wide counts cannot delay the site total.
select cron.schedule('sciscape-campaign-field-totals', '1-59/2 * * * *', $job$
  select sciscape_private.refresh_campaign_field_totals();
$job$);

-- Keep the rolling sidebar counts fresh without running the aggregate on reads.
select cron.schedule('sciscape-campaign-field-activity', '*/2 * * * *', $job$
  set local transaction_timeout = '30s';
  select sciscape_private.refresh_campaign_field_activity();
$job$);

select cron.schedule('sciscape-homepage-feed', '* * * * *', $job$
  set local transaction_timeout = '30s';
  select sciscape_private.refresh_homepage_feed();
$job$);

-- Existing publications retain exact search results while ranking vectors are filled.
-- New publications are filled at admission. Retire this job after the last key range.
select cron.schedule('sciscape-search-vector-backfill', '* * * * *', $job$
  set local lock_timeout = '3s';
  set local transaction_timeout = '15s';
  select cron.unschedule('sciscape-search-vector-backfill')
   where not sciscape_private.backfill_catalog_search_vectors();
$job$);
