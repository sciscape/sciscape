-- Supabase Cron schedules for the scheduled Edge Functions and database
-- maintenance. Applied by `ops/deploy/deploy.sh ENV cron`; idempotent.
--
-- Enables the hosted pg_cron, pg_net, and Vault integrations idempotently. The cron secret is stored in Vault, never in Git.
-- psql variables: functions_url, cron_secret.

create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault;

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
