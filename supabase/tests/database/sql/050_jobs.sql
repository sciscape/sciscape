-- Jobs, leases, backoff, and rate limits. (SKIP LOCKED concurrency is covered
-- by run.sh with two sessions.)

do $$
declare
  id1 bigint;
  id2 bigint;
  j record;
  r jsonb;
  n int;
begin
  id1 := sciscape_private.enqueue_job('timestamp', 'timestamp:x', '{"a":1}');
  id2 := sciscape_private.enqueue_job('timestamp', 'timestamp:x', '{"a":2}');
  perform t.eq(id1, id2, 'unique work key');
  perform t.eq((select max_attempts from sciscape_private.jobs where id = id1), 20, 'timestamp max attempts from settings');

  select * into j from sciscape_private.claim_jobs('timestamp', 5, 30);
  perform t.eq(j.id, id1, 'claimed');
  perform t.eq(j.attempts, 1, 'attempt counted');
  select count(*) into n from sciscape_private.claim_jobs('timestamp', 5, 30);
  perform t.eq(n, 0, 'leased job not claimable');

  -- Lost lease: an expired lease is reclaimed; the old token cannot complete.
  update sciscape_private.jobs set lease_expires_at = clock_timestamp() - interval '1 second' where id = id1;
  perform t.eq((select count(*) from sciscape_private.claim_jobs('timestamp', 5, 30))::int, 1, 'expired lease reclaimed');
  perform t.eq(sciscape_private.complete_job(id1, j.lease_token), false, 'old lease cannot complete');
  perform t.eq((select attempts from sciscape_private.jobs where id = id1), 2, 'second attempt');

  -- Backoff doubles: attempt 2 -> 60 s.
  r := sciscape_private.fail_job(id1, (select lease_token from sciscape_private.jobs where id = id1), 'timeout');
  perform t.eq(r ->> 'state', 'pending', 'pending after failure');
  perform t.assert((select next_attempt_at - clock_timestamp() from sciscape_private.jobs where id = id1) between interval '55 seconds' and interval '61 seconds', 'backoff 60 s');

  -- Release (pacing) does not count the attempt.
  update sciscape_private.jobs set next_attempt_at = clock_timestamp() where id = id1;
  select * into j from sciscape_private.claim_jobs('timestamp', 1, 30);
  perform t.eq(j.attempts, 3, 'third attempt');
  perform t.eq(sciscape_private.release_job(j.id, j.lease_token, 0), true, 'released');
  perform t.eq((select attempts from sciscape_private.jobs where id = id1), 2, 'attempt not counted');

  -- Permanent failure -> dead; max attempts -> dead.
  select * into j from sciscape_private.claim_jobs('timestamp', 1, 30);
  r := sciscape_private.fail_job(j.id, j.lease_token, 'bad config', false);
  perform t.eq(r ->> 'state', 'dead', 'permanent failure dead');
  -- A dead timestamp job is not re-armed by a plain enqueue.
  perform sciscape_private.enqueue_job('timestamp', 'timestamp:x');
  perform t.eq((select state from sciscape_private.jobs where id = id1), 'dead', 'plain enqueue keeps state');

  id2 := sciscape_private.enqueue_job('source_recheck', 'source_recheck:y', '{}');
  update sciscape_private.jobs set max_attempts = 1 where id = id2;
  select * into j from sciscape_private.claim_jobs('source_recheck', 1, 30);
  r := sciscape_private.fail_job(j.id, j.lease_token, 'down', true);
  perform t.eq(r ->> 'state', 'dead', 'max attempts dead');
  -- Re-arm resets a finished recheck.
  perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:y', '{}', true);
  perform t.eq((select state || ':' || attempts from sciscape_private.jobs where id = id2), 'pending:0', 're-armed');
  select * into j from sciscape_private.claim_jobs('source_recheck', 1, 30);
  perform t.eq(sciscape_private.complete_job(j.id, j.lease_token, '{"status":"ok"}'), true, 'completed');
  perform t.eq((select state from sciscape_private.jobs where id = id2), 'succeeded', 'succeeded');

  -- Explicit retry_after overrides backoff.
  id2 := sciscape_private.enqueue_job('source_recheck', 'source_recheck:z', '{}');
  select * into j from sciscape_private.claim_jobs('source_recheck', 1, 30);
  perform sciscape_private.fail_job(j.id, j.lease_token, '429', true, 5);
  perform t.assert((select next_attempt_at - clock_timestamp() from sciscape_private.jobs where id = id2) <= interval '5 seconds', 'retry_after honored');
end $$;

-- Rate limits: GCRA with burst 1 enforces >= interval spacing (1 req/s).
do $$
declare
  r jsonb;
  cfg jsonb := sciscape_private.setting('timestamp_authority');
begin
  perform t.eq(cfg ->> 'url', 'https://tsr.open-tsa.eu/', 'Open TSA default');
  perform t.eq(cfg ->> 'ca_certificate_url', 'https://open-tsa.eu/certs/tsa-root.crt', 'Open TSA timestamping CA');
  perform t.eq((cfg ->> 'min_request_interval_ms')::int, 1000, '1 req/s');

  r := sciscape_private.rate_limit_take(cfg ->> 'rate_limit_bucket', 1000);
  perform t.eq((r ->> 'allowed')::boolean, true, 'first allowed');
  r := sciscape_private.rate_limit_take(cfg ->> 'rate_limit_bucket', 1000);
  perform t.eq((r ->> 'allowed')::boolean, false, 'second within 1 s denied');
  perform t.assert((r ->> 'retry_after_ms')::int between 1 and 1000, 'retry_after_ms');
  perform pg_sleep(((r ->> 'retry_after_ms')::int + 20) / 1000.0);
  r := sciscape_private.rate_limit_take(cfg ->> 'rate_limit_bucket', 1000);
  perform t.eq((r ->> 'allowed')::boolean, true, 'allowed after interval');

  -- Per-IP submission buckets are independent; burst allows bursts.
  perform t.eq((sciscape_private.rate_limit_take('submit:192.0.2.1', 1000) ->> 'allowed')::boolean, true, 'ip1');
  perform t.eq((sciscape_private.rate_limit_take('submit:192.0.2.2', 1000) ->> 'allowed')::boolean, true, 'ip2 independent');
  perform t.eq((sciscape_private.rate_limit_take('burst', 1000, 3) ->> 'allowed')::boolean, true, 'burst 1');
  perform t.eq((sciscape_private.rate_limit_take('burst', 1000, 3) ->> 'allowed')::boolean, true, 'burst 2');
  perform t.eq((sciscape_private.rate_limit_take('burst', 1000, 3) ->> 'allowed')::boolean, true, 'burst 3');
  perform t.eq((sciscape_private.rate_limit_take('burst', 1000, 3) ->> 'allowed')::boolean, false, 'burst exhausted');
  update sciscape_private.rate_limits set tat = clock_timestamp() - interval '2 hours' where bucket = 'burst';
  perform t.assert(sciscape_private.rate_limit_prune() >= 1, 'prune idle buckets');
end $$;

-- Source recheck scheduling.
do $$
declare
  p t.pub := t.make_pub('recheck', 'k-recheck');
begin
  perform t.submit(p);
  update sciscape_private.locations set last_checked_at = now() - interval '8 days' where publication_id = p.id;
  perform t.eq(sciscape_private.schedule_source_rechecks('7 days'), 1, 'one recheck scheduled');
  perform t.eq((select count(*) from sciscape_private.jobs where work_key like 'source_recheck:' || p.id || '%'), 1::bigint, 'recheck job');
end $$;
