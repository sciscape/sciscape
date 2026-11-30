-- Jobs: durable work items, verification locks, and rate limits.

create table sciscape_private.jobs (
  id bigint generated always as identity primary key,
  kind text not null,
  work_key text not null,
  input jsonb not null default '{}'::jsonb,
  state text not null default 'pending',
  attempts integer not null default 0,
  max_attempts integer not null,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint jobs_work_key unique (work_key),
  constraint jobs_kind check (kind in ('timestamp', 'source_recheck')),
  constraint jobs_state check (state in ('pending', 'running', 'succeeded', 'dead')),
  constraint jobs_attempts check (attempts >= 0 and max_attempts >= 1),
  constraint jobs_lease check ((state = 'running') = (lease_token is not null)),
  constraint jobs_last_error check (last_error is null or length(last_error) <= 2000)
);
comment on table sciscape_private.jobs is
  'Durable work items. work_key is unique; timestamp jobs commit in the admission transaction.';

create index jobs_due on sciscape_private.jobs (kind, next_attempt_at) where state in ('pending', 'running');

-- Contract: enqueue idempotently. p_rearm resets a finished job to pending
-- (used for rechecks); without it an existing job of any state is kept.
create function sciscape_private.enqueue_job(
  p_kind text,
  p_work_key text,
  p_input jsonb default '{}'::jsonb,
  p_rearm boolean default false,
  p_run_at timestamptz default now()
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  v_max integer := coalesce((sciscape_private.setting('jobs') #>> array['max_attempts', p_kind])::integer, 10);
begin
  insert into sciscape_private.jobs as j (kind, work_key, input, max_attempts, next_attempt_at)
  values (p_kind, p_work_key, coalesce(p_input, '{}'::jsonb), v_max, p_run_at)
  on conflict (work_key) do update
     set state = 'pending', attempts = 0, input = excluded.input, next_attempt_at = excluded.next_attempt_at,
         last_error = null, result = null, completed_at = null, updated_at = now()
   where p_rearm and j.state in ('succeeded', 'dead')
  returning j.id into v_id;
  if v_id is null then
    select j.id into v_id from sciscape_private.jobs j where j.work_key = p_work_key;
  end if;
  return v_id;
end
$$;

-- Contract: claim due jobs with FOR UPDATE SKIP LOCKED. Expired leases are
-- reclaimed. Each claim counts one attempt.
create function sciscape_private.claim_jobs(
  p_kind text,
  p_limit integer default 1,
  p_lease_seconds integer default 120
)
returns table (id bigint, work_key text, input jsonb, attempts integer, lease_token uuid, lease_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_limit not between 1 and 100 or p_lease_seconds not between 5 and 3600 then
    raise exception using errcode = '22023', message = 'invalid claim limit or lease';
  end if;
  -- Jobs whose lease expired after the final attempt are dead.
  update sciscape_private.jobs j
     set state = 'dead', lease_token = null, lease_expires_at = null,
         last_error = coalesce(j.last_error, 'lease expired'), updated_at = v_now
   where j.kind = p_kind and j.state = 'running' and j.lease_expires_at <= v_now and j.attempts >= j.max_attempts;

  return query
  with due as (
    select j.id
      from sciscape_private.jobs j
     where j.kind = p_kind
       and ((j.state = 'pending' and j.next_attempt_at <= v_now)
            or (j.state = 'running' and j.lease_expires_at <= v_now))
     order by j.next_attempt_at, j.id
     limit p_limit
     for update skip locked
  )
  update sciscape_private.jobs j
     set state = 'running',
         attempts = j.attempts + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
         updated_at = v_now
    from due
   where j.id = due.id
  returning j.id, j.work_key, j.input, j.attempts, j.lease_token, j.lease_expires_at;
end
$$;

-- Contract: finish a claimed job. False when the lease was lost.
create function sciscape_private.complete_job(p_id bigint, p_lease_token uuid, p_result jsonb default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.jobs j
     set state = 'succeeded', result = p_result, lease_token = null, lease_expires_at = null,
         completed_at = clock_timestamp(), updated_at = clock_timestamp()
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running';
  return found;
end
$$;

-- Contract: record a failed attempt. Retryable failures back off exponentially
-- (settings.jobs) unless p_retry_after_seconds is given; the job becomes dead
-- after max_attempts or a permanent failure. Returns the new state, or null
-- when the lease was lost.
create function sciscape_private.fail_job(
  p_id bigint,
  p_lease_token uuid,
  p_error text,
  p_retryable boolean default true,
  p_retry_after_seconds integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job sciscape_private.jobs%rowtype;
  v_cfg jsonb := sciscape_private.setting('jobs');
  v_base numeric := coalesce((v_cfg ->> 'backoff_base_seconds')::numeric, 30);
  v_cap numeric := coalesce((v_cfg ->> 'backoff_max_seconds')::numeric, 21600);
  v_delay numeric;
  v_state text;
begin
  select * into v_job from sciscape_private.jobs j
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running'
   for update;
  if not found then
    return null;
  end if;
  v_delay := coalesce(p_retry_after_seconds::numeric, least(v_base * power(2::numeric, greatest(v_job.attempts - 1, 0)), v_cap));
  v_state := case when p_retryable and v_job.attempts < v_job.max_attempts then 'pending' else 'dead' end;
  update sciscape_private.jobs j
     set state = v_state,
         last_error = left(p_error, 2000),
         next_attempt_at = case when v_state = 'pending' then clock_timestamp() + make_interval(secs => v_delay::double precision) else j.next_attempt_at end,
         lease_token = null, lease_expires_at = null,
         completed_at = case when v_state = 'dead' then clock_timestamp() end,
         updated_at = clock_timestamp()
   where j.id = p_id
  returning j.next_attempt_at into v_job.next_attempt_at;
  return jsonb_build_object('state', v_state, 'attempts', v_job.attempts, 'next_attempt_at',
                            case when v_state = 'pending' then v_job.next_attempt_at end);
end
$$;

-- Contract: return a claimed job unprocessed (for example, TSA pacing denied
-- the request). The attempt is not counted.
create function sciscape_private.release_job(p_id bigint, p_lease_token uuid, p_delay_seconds numeric default 1)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.jobs j
     set state = 'pending', attempts = greatest(j.attempts - 1, 0),
         next_attempt_at = clock_timestamp() + make_interval(secs => p_delay_seconds::double precision),
         lease_token = null, lease_expires_at = null, updated_at = clock_timestamp()
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running';
  return found;
end
$$;

-- Contract: enqueue rechecks for registered locations not checked since p_older_than.
create function sciscape_private.schedule_source_rechecks(p_older_than interval default '7 days', p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_loc record;
  v_claim record;
begin
  for v_loc in
    select l.publication_id, l.descriptor
      from sciscape_private.locations l
     where l.last_checked_at < now() - p_older_than
     order by l.last_checked_at
     limit p_limit
  loop
    perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || v_loc.publication_id || ':' || v_loc.descriptor,
      jsonb_build_object('publication_id', v_loc.publication_id, 'descriptor', v_loc.descriptor), true);
    v_count := v_count + 1;
  end loop;

  -- A fully lapsed claim still credits publications admitted under it, so
  -- check that it is still hosted. Stamped here so a dead host is not retried every run.
  for v_claim in
    select c.key_x, c.account_type, c.account_id, max(c.expires_at) as expires_at
      from sciscape_private.account_claims c
     where c.invalidated_at is null
       and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x)
     group by c.key_x, c.account_type, c.account_id
    having max(c.expires_at) <= now()
       and max(c.checked_at) < now() - p_older_than
       and bool_or(exists (select 1 from sciscape_private.admission_claims ac where ac.claim_id = c.id)
         or exists (select 1 from sciscape_private.vote_claims vc where vc.claim_id = c.id))
     order by max(c.checked_at)
     limit p_limit
  loop
    update sciscape_private.account_claims c
       set checked_at = now()
     where c.key_x = v_claim.key_x and c.account_type = v_claim.account_type and c.account_id = v_claim.account_id
       and c.invalidated_at is null;
    perform sciscape_private.enqueue_job('source_recheck',
      'claim_recheck:' || v_claim.key_x || ':' || v_claim.account_type || ':' || v_claim.account_id,
      jsonb_build_object('key_x', v_claim.key_x, 'expires', v_claim.expires_at,
        'account', jsonb_build_object('type', v_claim.account_type, 'id', v_claim.account_id)), true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end
$$;

create table sciscape_private.verification_locks (
  publication_id text collate "C" primary key,
  owner_token uuid not null,
  acquired_at timestamptz not null,
  expires_at timestamptz not null,
  constraint verification_locks_id check (publication_id ~ '^[0-9a-f]{64}$')
);
comment on table sciscape_private.verification_locks is
  'One verifier per publication ID. Transient; excluded from backups and checkpoints.';

-- Contract: acquire the per-publication verification lock. An expired lock is
-- taken over. When occupied, returns retry_after_seconds for the 429 response.
create function sciscape_private.acquire_verification_lock(p_id text, p_ttl_seconds integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_ttl integer := coalesce(p_ttl_seconds, (sciscape_private.setting('submissions') ->> 'verification_lock_seconds')::integer, 180);
  v_token uuid := gen_random_uuid();
  v_row sciscape_private.verification_locks%rowtype;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if v_ttl not between 1 and 900 then
    raise exception using errcode = '22023', message = 'lock ttl must be 1..900 seconds';
  end if;
  insert into sciscape_private.verification_locks as l (publication_id, owner_token, acquired_at, expires_at)
  values (p_id, v_token, v_now, v_now + make_interval(secs => v_ttl))
  on conflict (publication_id) do update
     set owner_token = excluded.owner_token, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
   where l.expires_at <= v_now
  returning l.* into v_row;
  if v_row.owner_token is null then
    select * into v_row from sciscape_private.verification_locks l where l.publication_id = p_id;
    -- A live verifier can release early. Keep the same short retry hint while
    -- fixed and renewable callers overlap during a rolling deploy.
    return jsonb_build_object('acquired', false,
      'retry_after_seconds', least(coalesce(p_ttl_seconds, 5),
        greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now)))))::integer);
  end if;
  return jsonb_build_object('acquired', true, 'owner_token', v_row.owner_token, 'expires_at', v_row.expires_at, 'ttl_seconds', v_ttl);
end
$$;

-- Only the current, unexpired owner may renew. Never resurrect an expired lease.
create function sciscape_private.renew_verification_lock(p_id text, p_owner_token uuid, p_ttl_seconds integer default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_expires timestamptz;
  v_ttl integer := coalesce(p_ttl_seconds, (sciscape_private.setting('submissions') ->> 'verification_lease_seconds')::integer, 5);
begin
  if v_ttl not between 1 and 900 then
    raise exception using errcode = '22023', message = 'lock ttl must be 1..900 seconds';
  end if;
  select l.expires_at into v_expires
    from sciscape_private.verification_locks l
   where l.publication_id = p_id and l.owner_token = p_owner_token
   for update;
  -- Check time after any row-lock wait, not before it: an expired owner must
  -- not revive a lease merely because its renewal was queued before expiry.
  v_now := clock_timestamp();
  if v_expires is null or v_expires <= v_now then return false; end if;
  update sciscape_private.verification_locks l
     set expires_at = v_now + make_interval(secs => v_ttl)
   where l.publication_id = p_id and l.owner_token = p_owner_token;
  return true;
end
$$;

-- Submission failure writes need the same ownership fence as successful saves.
create function sciscape_private.record_verification_location_check(
  p_lock_token uuid, p_id text, p_descriptor text, p_status text, p_detail text, p_checked_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expires timestamptz;
begin
  select l.expires_at into v_expires from sciscape_private.verification_locks l
   where l.publication_id = p_id and l.owner_token = p_lock_token
   for update;
  if v_expires is null or v_expires <= clock_timestamp() then
    return sciscape_private.api_error(409, 'verification_lock_lost', 'Verification lease lost; retry submission', true);
  end if;
  return sciscape_private.record_location_check(p_id, p_descriptor, p_status, p_detail, p_checked_at);
end
$$;

-- Contract: release the lock if still owned.
create function sciscape_private.release_verification_lock(p_id text, p_owner_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from sciscape_private.verification_locks l where l.publication_id = p_id and l.owner_token = p_owner_token;
  return found;
end
$$;

-- Generic cell rate algorithm state. Unlogged: limits reset after a crash,
-- which only relaxes limits briefly.
create unlogged table sciscape_private.rate_limits (
  bucket text primary key,
  tat timestamptz not null,
  constraint rate_limits_bucket check (length(bucket) between 1 and 200)
);
comment on table sciscape_private.rate_limits is
  'Theoretical arrival time per bucket (GCRA). Buckets: submit:<ip>, report:<ip>, tsa:<host>. Transient; not backed up.';

-- Contract: take one token from a bucket. p_interval_ms is the emission
-- interval; p_burst requests may arrive together. With burst 1 consecutive
-- allowed requests are at least p_interval_ms apart (FreeTSA: 1 req/s).
create function sciscape_private.rate_limit_take(p_bucket text, p_interval_ms integer, p_burst integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_t interval := make_interval(secs => p_interval_ms / 1000.0);
  v_tau interval := make_interval(secs => p_interval_ms * (p_burst - 1) / 1000.0);
  v_tat timestamptz;
begin
  if p_interval_ms < 1 or p_burst < 1 then
    raise exception using errcode = '22023', message = 'invalid rate limit';
  end if;
  insert into sciscape_private.rate_limits as r (bucket, tat)
  values (p_bucket, v_now + v_t)
  on conflict (bucket) do update
     set tat = greatest(r.tat, v_now) + v_t
   where greatest(r.tat, v_now) - v_now <= v_tau
  returning r.tat into v_tat;
  if v_tat is not null then
    return jsonb_build_object('allowed', true, 'retry_after_ms', 0);
  end if;
  select r.tat into v_tat from sciscape_private.rate_limits r where r.bucket = p_bucket;
  return jsonb_build_object('allowed', false,
    'retry_after_ms', greatest(1, ceil(extract(epoch from (v_tat - v_tau - v_now)) * 1000))::integer);
end
$$;

-- Contract: drop idle buckets (call from a scheduled job).
create function sciscape_private.rate_limit_prune(p_idle interval default '1 hour')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from sciscape_private.rate_limits r where r.tat < clock_timestamp() - p_idle;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;
