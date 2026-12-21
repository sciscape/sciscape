-- Submission contract: locks, statuses, idempotency, integrity checks.

-- Verification lock: one owner, 429-style retry info, expiry takeover, save
-- only while owned.
do $$
declare
  p t.pub := t.make_pub('lock', 'k-lock');
  a jsonb;
  b jsonb;
  r jsonb;
begin
  a := sciscape_private.acquire_verification_lock(p.id, 60);
  perform t.eq((a ->> 'acquired')::boolean, true, 'first lock acquired');
  b := sciscape_private.acquire_verification_lock(p.id, 60);
  perform t.eq((b ->> 'acquired')::boolean, false, 'second lock refused');
  perform t.assert((b ->> 'retry_after_seconds')::int between 1 and 60, 'retry_after_seconds in range');
  perform t.eq((a ->> 'ttl_seconds')::int, 60, 'owner knows lease duration');
  perform t.eq(sciscape_private.renew_verification_lock(p.id, gen_random_uuid(), 5), false, 'foreign owner cannot renew');
  perform t.eq(sciscape_private.renew_verification_lock(p.id, (a ->> 'owner_token')::uuid, 5), true, 'live owner can renew');
  b := sciscape_private.acquire_verification_lock(p.id);
  perform t.eq((b ->> 'acquired')::boolean, false, 'renewed lease excludes another verifier');
  perform t.assert((b ->> 'retry_after_seconds')::int between 1 and 5, 'short retry hint');

  -- Wrong token cannot save.
  r := sciscape_private.record_submission(gen_random_uuid(), p.id, p.manifest, p.signature, p.sci_json, 'v1',
         '[{"descriptor":"https://a.example/archive.json"}]');
  perform t.eq(r #>> '{error,code}', 'verification_lock_lost', 'foreign token refused');
  perform t.eq((r ->> 'http_status')::int, 409, 'lock lost is 409');
  perform t.eq((r #>> '{error,retryable}')::boolean, true, 'lock lost retryable');

  -- Expired lock: owner can no longer save, another worker takes over.
  update sciscape_private.verification_locks set expires_at = clock_timestamp() - interval '1 second' where publication_id = p.id;
  perform t.eq(sciscape_private.renew_verification_lock(p.id, (a ->> 'owner_token')::uuid), false, 'expired owner cannot renew');
  r := sciscape_private.record_submission((a ->> 'owner_token')::uuid, p.id, p.manifest, p.signature, p.sci_json, 'v1',
         '[{"descriptor":"https://a.example/archive.json"}]');
  perform t.eq(r #>> '{error,code}', 'verification_lock_lost', 'expired owner refused');
  b := sciscape_private.acquire_verification_lock(p.id, 60);
  perform t.eq((b ->> 'acquired')::boolean, true, 'expired lock taken over');
  perform t.eq(sciscape_private.renew_verification_lock(p.id, (a ->> 'owner_token')::uuid), false, 'old owner cannot renew after takeover');
  perform t.eq(sciscape_private.release_verification_lock(p.id, (a ->> 'owner_token')::uuid), false, 'old owner cannot release');
  perform t.eq(sciscape_private.release_verification_lock(p.id, (b ->> 'owner_token')::uuid), true, 'owner releases');
  perform t.eq((select count(*) from sciscape_private.publications where id = p.id), 0::bigint, 'nothing saved without lock');
end $$;

-- Rolling deployments preserve long legacy leases; failure writes are fenced.
do $$
declare
  p t.pub := t.make_pub('lease-failure', 'k-lease-failure');
  a jsonb;
  b jsonb;
  r jsonb;
  d text := 'https://archive.example/.well-known/sci/archive.json';
begin
  perform t.submit(p);
  a := sciscape_private.acquire_verification_lock(p.id);
  perform t.eq((a ->> 'ttl_seconds')::int, 180, 'old handler retains the long default after migration');
  b := sciscape_private.acquire_verification_lock(p.id);
  perform t.eq((b ->> 'retry_after_seconds')::int, 5, 'fixed callers retain the five-second retry hint');
  b := sciscape_private.acquire_verification_lock(p.id, 5);
  perform t.eq((b ->> 'retry_after_seconds')::int, 5, 'older renewable callers retain the five-second retry hint');
  perform sciscape_private.release_verification_lock(p.id, (a ->> 'owner_token')::uuid);
  perform t.assert(not (sciscape_private.setting('submissions') ? 'verification_lease_seconds'), 'submissions default to a fixed lease');
  a := sciscape_private.acquire_verification_lock(p.id, 5);
  perform t.eq((a ->> 'ttl_seconds')::int, 5, 'short lease remains available');
  r := sciscape_private.record_verification_location_check(gen_random_uuid(), p.id, d, 'unreachable', 'lost', now());
  perform t.eq(r #>> '{error,code}', 'verification_lock_lost', 'foreign failure write refused');
  update sciscape_private.verification_locks set expires_at = clock_timestamp() - interval '1 second' where publication_id = p.id;
  r := sciscape_private.record_verification_location_check((a ->> 'owner_token')::uuid, p.id, d, 'unreachable', 'lost', now());
  perform t.eq(r #>> '{error,code}', 'verification_lock_lost', 'expired failure write refused');
  b := sciscape_private.acquire_verification_lock(p.id, 5);
  r := sciscape_private.record_verification_location_check((a ->> 'owner_token')::uuid, p.id, d, 'unreachable', 'lost', now());
  perform t.eq(r #>> '{error,code}', 'verification_lock_lost', 'displaced failure write refused');
  perform t.eq((select status from sciscape_private.locations where publication_id = p.id and descriptor = d), 'ok', 'good location unchanged by stale failures');
  r := sciscape_private.record_verification_location_check((b ->> 'owner_token')::uuid, p.id, d, 'unreachable', 'real failure', now());
  perform t.eq((r ->> 'ok')::boolean, true, 'current owner may record a failure');
end $$;

-- A Site claim cannot admit a paper after its only qualifying location is excluded at save time.
do $$
declare
  p t.pub := t.make_pub('blocked-site-claim', 'k-blocked-site');
  site_domain text := 'sci.blocked-researcher.chatgpt.site';
  site_descriptor text := 'https://' || site_domain || '/.well-known/sci/archive.json';
  mirror text := 'https://site-mirror.example/archive.json';
  claim_id bigint := t.add_claim('k-blocked-site', 'domain', site_domain);
  result jsonb;
begin
  perform sciscape_private.block('source', site_descriptor, 'blocked during verification', 'op');
  result := t.submit(p, array[site_descriptor, mirror], p_claims => array[claim_id]);
  perform t.eq(result ->> 'reason', 'no_qualifying_association', 'blocked Site is excluded from admission');
  perform t.eq(result -> 'registered', jsonb_build_array(mirror), 'the passing mirror is still registered');
end $$;

-- Without an association: locations_recorded / no_qualifying_association;
-- no metadata retained; later admission after establishing a claim.
do $$
declare
  p t.pub := t.make_pub('lookup-only', 'k-lo');
  r jsonb;
  c bigint;
  first_at timestamptz;
begin
  r := t.submit(p);
  perform t.eq(r ->> 'status', 'locations_recorded', 'no claim: locations recorded');
  perform t.eq(r ->> 'reason', 'no_qualifying_association', 'reason no_qualifying_association');
  perform t.eq((r ->> 'http_status')::int, 200, 'locations_recorded is 200');
  perform t.assert(r ? 'accepted_at' and r -> 'accepted_at' = 'null'::jsonb, 'accepted_at null');
  perform t.assert(r ->> 'message' like 'Locations registered.%', 'message present');
  perform t.assert((select manifest is null and sci_json is null and metadata is null and accepted_at is null
                      from sciscape_private.publications where id = p.id), 'lookup-only keeps no metadata');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = p.id), 0::bigint, 'not in catalog');
  perform t.eq(sciscape_private.publication_page_state(p.id) ->> 'state', 'lookup_only', 'page state lookup_only');
  perform t.eq(sciscape_private.lookup_sources(p.id), '{"descriptors":["https://archive.example/.well-known/sci/archive.json"]}'::jsonb, 'sources');

  -- Non-qualifying claim (e.g. github) is evidence but does not admit.
  c := t.add_claim('k-lo', 'github', 'someone');
  r := t.submit(p, p_claims => array[c], p_qualifying => '{}');
  perform t.eq(r ->> 'reason', 'no_qualifying_association', 'non-qualifying claim does not admit');

  -- Expired claim does not qualify.
  update sciscape_private.account_claims set expires_at = now() - interval '1 minute' where id = c;
  r := t.submit(p, p_claims => array[c], p_qualifying => array[c]);
  perform t.eq(r ->> 'reason', 'no_qualifying_association', 'expired claim does not qualify');

  -- Resubmit after establishing a qualifying association: 201 accepted.
  c := t.add_claim('k-lo', 'domain', 'lab.example');
  r := t.submit(p, p_claims => array[c]);
  perform t.eq(r ->> 'status', 'accepted', 'accepted after claim');
  perform t.eq((r ->> 'http_status')::int, 201, 'new admission 201');
  perform t.eq((r ->> 'created')::boolean, true, 'created true');
  perform t.assert(not r ? 'reason', 'no reason on acceptance');
  first_at := (r ->> 'accepted_at')::timestamptz;
  perform t.assert((select manifest = p.manifest and signature = p.signature and sci_json = p.sci_json
                      and metadata ->> 'title' = 'Title lookup-only'
                      from sciscape_private.publications where id = p.id), 'catalog fields set together');
  perform t.eq((select count(*) from sciscape_private.admission_claims where publication_id = p.id), 1::bigint, 'admission claim linked');
  perform t.eq((select count(*) from sciscape_private.jobs where work_key = 'timestamp:' || p.id), 1::bigint, 'timestamp job enqueued');

  -- Existing admission: 200, same accepted_at, no new association needed.
  r := t.submit(p);
  perform t.eq((r ->> 'http_status')::int, 200, 'existing admission 200');
  perform t.eq(r ->> 'status', 'accepted', 'existing admission accepted');
  perform t.eq((r ->> 'created')::boolean, false, 'created false');
  perform t.eq((r ->> 'accepted_at')::timestamptz, first_at, 'accepted_at unchanged');
  perform t.eq((select count(*) from sciscape_private.jobs where work_key = 'timestamp:' || p.id), 1::bigint, 'one timestamp job');
end $$;

-- accepted_at and signed bytes are immutable.
do $$
declare
  p t.pub := t.admit('immutable', 'k-imm');
begin
  begin
    update sciscape_private.publications set accepted_at = now() - interval '1 day' where id = p.id;
    raise exception 'expected immutability error';
  exception when object_not_in_prerequisite_state then null;
  end;
  begin
    update sciscape_private.publications set sci_json = '\x00' where id = p.id;
    raise exception 'expected immutability error';
  exception when object_not_in_prerequisite_state then null;
  end;
end $$;

-- Integrity checks on bytes supplied by the edge function.
do $$
declare
  p t.pub := t.make_pub('integrity', 'k-int', '{"citations":[{"target":"doi:10.1000/1"}]}');
  q t.pub := t.make_pub('other', 'k-int');
  l jsonb := sciscape_private.acquire_verification_lock(p.id, 60);
  tok uuid := (l ->> 'owner_token')::uuid;
  loc jsonb := '[{"descriptor":"https://a.example/archive.json"}]';
begin
  begin
    perform sciscape_private.record_submission(tok, p.id, q.manifest, p.signature, p.sci_json, 'v1', loc, '{}', '{}', array['doi:10.1000/1']);
    raise exception 'expected manifest mismatch';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.record_submission(tok, p.id, p.manifest, p.signature, q.sci_json, 'v1', loc, '{}', '{}', array['doi:10.1000/1']);
    raise exception 'expected sci.json mismatch';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.record_submission(tok, p.id, p.manifest, '\x0102', p.sci_json, 'v1', loc, '{}', '{}', array['doi:10.1000/1']);
    raise exception 'expected signature length error';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.record_submission(tok, p.id, p.manifest, p.signature, p.sci_json, 'v1', loc);
    raise exception 'expected citation key count error';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.record_submission(tok, p.id, p.manifest, p.signature, p.sci_json, 'v1',
      '[{"descriptor":"http://insecure.example/archive.json"}]', '{}', '{}', array['doi:10.1000/1']);
    raise exception 'expected descriptor error';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform sciscape_private.record_submission(tok, p.id, p.manifest, p.signature, p.sci_json, 'v1',
      '[{"descriptor":"https://a.example/x"},{"descriptor":"https://a.example/x"}]', '{}', '{}', array['doi:10.1000/1']);
    raise exception 'expected duplicate descriptor error';
  exception when invalid_parameter_value then null;
  end;
  -- Claim of another key is rejected.
  perform sciscape_private.release_verification_lock(p.id, tok);
  begin
    perform t.submit(p, p_claims => array[t.add_claim('someone-else', 'domain', 'x.example')], p_target_keys => array['doi:10.1000/1']);
    raise exception 'expected foreign claim error';
  exception when invalid_parameter_value then null;
  end;
end $$;

-- Location results: none passing -> error and no registration; failures mark
-- registered locations; reuse keeps verified_at.
do $$
declare
  p t.pub := t.make_pub('locations', 'k-loc');
  r jsonb;
  l jsonb;
  v1 timestamptz;
begin
  r := t.submit(p, p_status => 'invalid');
  perform t.eq(r #>> '{error,code}', 'no_verified_location', 'no passing location');
  perform t.eq((r ->> 'http_status')::int, 422, '422');
  r := t.submit(p, p_status => 'unreachable');
  perform t.eq(r #>> '{error,code}', 'source_unavailable', 'transient failure');
  perform t.eq((r ->> 'http_status')::int, 503, '503');
  perform t.eq((select count(*) from sciscape_private.publications where id = p.id), 0::bigint, 'failed submission registers nothing');

  r := t.submit(p, array['https://a.example/archive.json', 'https://b.example/archive.json']);
  perform t.eq(jsonb_array_length(r -> 'registered'), 2, 'two registered');
  v1 := (select verified_at from sciscape_private.locations where publication_id = p.id and descriptor = 'https://a.example/archive.json');
  perform t.eq(sciscape_private.location_check_reusable(p.id, 'https://a.example/archive.json'), true, 'reusable');

  -- b fails (missing): omitted from lookup; a reused keeps verified_at.
  l := sciscape_private.acquire_verification_lock(p.id, 60);
  perform pg_sleep(0.01);
  r := sciscape_private.record_submission((l ->> 'owner_token')::uuid, p.id, p.manifest, p.signature, p.sci_json, 'v2',
        '[{"descriptor":"https://a.example/archive.json","status":"ok","reused":true},
          {"descriptor":"https://b.example/archive.json","status":"missing","detail":"404"}]');
  perform sciscape_private.release_verification_lock(p.id, (l ->> 'owner_token')::uuid);
  perform t.eq(r ->> 'status', 'locations_recorded', 'partial pass ok');
  perform t.eq((select verified_at from sciscape_private.locations where publication_id = p.id and descriptor = 'https://a.example/archive.json'), v1, 'reuse keeps verified_at');
  perform t.eq((select status from sciscape_private.locations where publication_id = p.id and descriptor = 'https://b.example/archive.json'), 'missing', 'b marked missing');
  perform t.eq(sciscape_private.location_check_reusable(p.id, 'https://b.example/archive.json'), false, 'failed not reusable');
  perform t.eq(sciscape_private.reusable_locations(p.id, array[
    'https://b.example/archive.json', 'https://a.example/archive.json', 'https://missing.example/archive.json'
  ]), array['https://a.example/archive.json'], 'one lookup returns only reusable requested locations');
  perform t.eq(sciscape_private.reusable_locations(p.id, '{}'::text[]), '{}'::text[], 'empty batch');
  perform t.eq(sciscape_private.lookup_sources(p.id), '{"descriptors":["https://a.example/archive.json"]}'::jsonb, 'missing source omitted');

  -- Reuse of a failed location is refused (must re-verify).
  l := sciscape_private.acquire_verification_lock(p.id, 60);
  r := sciscape_private.record_submission((l ->> 'owner_token')::uuid, p.id, p.manifest, p.signature, p.sci_json, 'v2',
        '[{"descriptor":"https://b.example/archive.json","status":"ok","reused":true}]');
  perform sciscape_private.release_verification_lock(p.id, (l ->> 'owner_token')::uuid);
  perform t.eq(r #>> '{error,code}', 'no_verified_location', 'reuse of failed location refused');

  -- Server recheck restores b.
  r := sciscape_private.record_location_check(p.id, 'https://b.example/archive.json', 'ok');
  perform t.eq((r ->> 'ok')::boolean, true, 'recheck recorded');
  perform t.eq(jsonb_array_length(sciscape_private.lookup_sources(p.id) -> 'descriptors'), 2, 'b restored');
  r := sciscape_private.record_location_check(p.id, 'https://nope.example/archive.json', 'ok');
  perform t.eq((r ->> 'http_status')::int, 404, 'unknown location 404');
end $$;

-- Citations stored from sci.json with supplied target keys.
do $$
declare
  p t.pub := t.admit('citing', 'k-cit',
    '{"citations":[{"target":"doi:10.1000/ABC","relations":["supports","uses"],"reason":"Because"},{"target":"https://example.org/x#y"}]}',
    p_target_keys => array['doi:10.1000/abc', 'https://example.org/x#y']);
begin
  perform t.eq((select count(*) from sciscape_private.citations where source_id = p.id), 2::bigint, 'two citations');
  perform t.assert((select relations = array['supports','uses'] and target = 'doi:10.1000/ABC' and target_key = 'doi:10.1000/abc' and reason = 'Because'
                      from sciscape_private.citations where source_id = p.id and position = 0), 'citation 0 fields');
  perform t.assert((select relations is null and reason is null from sciscape_private.citations where source_id = p.id and position = 1), 'absent relations stay null');
end $$;

-- Claims: blocked account, revoked key, expired claim, dedup by bytes.
do $$
declare
  r jsonb;
  c1 bigint;
  c2 bigint;
begin
  c1 := t.add_claim('k-claim', 'domain', 'claims.example', '2027-01-01T00:00:00Z');
  c2 := t.add_claim('k-claim', 'domain', 'claims.example', '2027-01-01T00:00:00Z');
  perform t.eq(c1, c2, 'identical claim bytes dedup');
  c2 := t.add_claim('k-claim', 'domain', 'claims.example', '2027-02-01T00:00:00Z');
  perform t.assert(c1 <> c2, 'renewed claim is a new row');
  perform t.eq(jsonb_array_length(sciscape_private.reusable_account_claims(t.key_x('k-claim'))), 2, 'two reusable claims');
  perform t.eq(sciscape_private.record_account_check_failure(t.key_x('k-claim'), 'domain', 'claims.example'), 2, 'failure invalidates');
  perform t.eq(jsonb_array_length(sciscape_private.reusable_account_claims(t.key_x('k-claim'))), 0, 'no reusable after failure');

  r := sciscape_private.record_account_claim(t.claim('k-claim', 'domain', 'old.example', now() - interval '1 day'), t.sig('x'));
  perform t.eq(r #>> '{error,code}', 'claim_expired', 'expired claim refused');

  perform sciscape_private.record_revocation(t.revocation('k-claim'), t.sig('rev'));
  r := sciscape_private.record_account_claim(t.claim('k-claim', 'domain', 'new.example'), t.sig('y'));
  perform t.eq(r #>> '{error,code}', 'revoked_key', 'claim for revoked key refused');
end $$;
