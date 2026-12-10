-- Protocol scenario fixtures (fixtures/scenarios.json, copied from
-- sciscape/sci/protocol/test-vectors/0.1, kind "scenario"). Each block names the
-- scenario id; run.sh checks every id in scenarios.json appears here.
-- Publication: minimal-baseline (real manifest, signature, and sci.json bytes).
-- Key: B0FOUbkEkRCSvkhN3_l43qNcIhewT-QlZq-BnxuvDPg.

create temp table fx as
select pg_read_binary_file(:'fixtures' || '/minimal-baseline/manifest.json') as manifest,
       pg_read_binary_file(:'fixtures' || '/minimal-baseline/manifest.json.sig') as signature,
       pg_read_binary_file(:'fixtures' || '/minimal-baseline/sci.json') as sci_json,
       pg_read_binary_file(:'fixtures' || '/revocation-valid/revocation.json') as rev_record,
       pg_read_binary_file(:'fixtures' || '/revocation-valid/revocation.json.sig') as rev_sig,
       'c016f424ed267b2edc1784101e4bd15b9950957b61f83af22efdaafc450f41f9'::text as id,
       'B0FOUbkEkRCSvkhN3_l43qNcIhewT-QlZq-BnxuvDPg'::text as key_x;

create function pg_temp.fixture_pub() returns t.pub language sql as $$
  select (id, manifest, signature, sci_json, key_x)::t.pub from fx
$$;

create function pg_temp.fixture_claim() returns bigint language plpgsql as $$
declare
  r jsonb;
begin
  r := sciscape_private.record_account_claim(convert_to(jsonb_build_object(
         'schema', 'sci-key-claim/0.1',
         'public_key', jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', (select key_x from fx)),
         'account', jsonb_build_object('type', 'domain', 'id', 'example.org'),
         'expires', to_char((now() + interval '30 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text, 'UTF8'),
       t.sig('fixture-claim'));
  return (r ->> 'claim_id')::bigint;
end $$;

-- Reset state between scenarios (test-only).
create function pg_temp.reset() returns void language plpgsql as $$
begin
  truncate sciscape_private.citations, sciscape_private.admission_claims, sciscape_private.reports,
           sciscape_private.locations, sciscape_private.timestamp_proofs, sciscape_private.jobs,
           sciscape_private.account_claims, sciscape_private.revocations, sciscape_private.publications,
           sciscape_private.verification_locks, sciscape_private.signing_keys cascade;
end $$;

-- Fixture sanity: real bytes satisfy the database integrity checks.
do $$
begin
  perform t.eq(encode(sha256((select manifest from fx)), 'hex'), (select id from fx), 'fixture manifest hash is the id');
end $$;

-- scenario: revocation-after-admission  expected {catalog_entry: retained, key_status: revoked}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  r jsonb;
begin
  perform pg_temp.reset();
  r := t.submit(p, p_claims => array[pg_temp.fixture_claim()]);              -- admit_publication
  perform t.eq(r ->> 'status', 'accepted', 'admitted');
  r := sciscape_private.record_revocation((select rev_record from fx), (select rev_sig from fx));  -- verify_revocation
  perform t.eq(r ->> 'status', 'revoked', 'revocation recorded');
  perform t.eq(r ->> 'x', p.key_x, 'revoked x');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'catalog_entry retained');
  perform t.eq((select revoked from sciscape_catalog_v1.publications where id = p.id), true, 'key_status revoked');
  perform t.eq((select current_accounts from sciscape_catalog_v1.publications where id = p.id), '[]'::jsonb,
               'revocation ends current associations');
  perform t.eq((select admission_accounts from sciscape_catalog_v1.publications where id = p.id),
               '[{"id":"example.org","type":"domain"}]'::jsonb, 'admission evidence kept');
  perform t.eq(sciscape_private.publication_page_state(p.id) ->> 'state', 'catalog', 'page still catalog');
  -- Existing admission stays accepted on resubmission even after revocation.
  r := t.submit(p);
  perform t.eq(r ->> 'status', 'accepted', 'existing admission still accepted');
  -- Repeat revocation returns the same state.
  r := sciscape_private.record_revocation((select rev_record from fx), (select rev_sig from fx));
  perform t.eq((r ->> 'created')::boolean, false, 'repeat revocation idempotent');
  perform t.eq((select count(*) from sciscape_private.revocations), 1::bigint, 'one revocation');
end $$;

-- scenario: revocation-before-admission  expected {new_admission: reject, reason: revoked_key}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  r jsonb;
  c bigint;
begin
  perform pg_temp.reset();
  c := pg_temp.fixture_claim();                                               -- claim verified before revocation
  r := sciscape_private.record_revocation((select rev_record from fx), (select rev_sig from fx));  -- verify_revocation
  r := t.submit(p, p_claims => array[c]);                                     -- attempt_admission
  perform t.eq(r ->> 'status', 'locations_recorded', 'new_admission reject');
  perform t.eq(r ->> 'reason', 'revoked_key', 'reason revoked_key');
  perform t.eq(jsonb_array_length(r -> 'registered'), 1, 'revocation alone permits location registration');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications), 0::bigint, 'not admitted');
  perform t.eq(sciscape_private.publication_page_state(p.id) ->> 'state', 'lookup_only', 'lookup only');
end $$;

-- scenario: revocation-source-disappears  expected {key_status: revoked}
do $$
declare
  r jsonb;
begin
  perform pg_temp.reset();
  r := sciscape_private.record_revocation((select rev_record from fx), (select rev_sig from fx));  -- verify_revocation
  -- source_returns_404: nothing removes a verified revocation; lookup still serves it.
  perform t.eq(sciscape_private.revocation_file((select key_x from fx), 'revocation.json'), (select rev_record from fx), 'record served');
  perform t.eq(sciscape_private.revocation_file((select key_x from fx), 'revocation.json.sig'), (select rev_sig from fx), 'signature served');
  perform t.eq((select count(*) from sciscape_private.revocations where key_x = (select key_x from fx)), 1::bigint, 'key_status revoked');
end $$;

-- scenario: revocation-lookup-404  expected {key_status: unknown, must_not_infer: never_revoked}
do $$
begin
  perform pg_temp.reset();
  perform t.assert(sciscape_private.revocation_file((select key_x from fx), 'revocation.json') is null, 'lookup 404 (null)');
  perform t.assert(sciscape_private.revocation_file((select key_x from fx), 'revocation.json.sig.tsr') is null, 'tsr 404 (null)');
  -- The contract exposes absence only as null/404; no "never revoked" state exists.
  perform t.assert(not exists (select 1 from sciscape_private.revocations), 'no inferred record');
end $$;

-- scenario: submission-mirror-registration  expected {publication_ids: 1, location_registrations: 2}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
begin
  perform pg_temp.reset();
  perform t.submit(p, array['https://first.example/.well-known/sci/archive.json']);      -- submit_location
  perform t.submit(p, array['https://mirror.example/.well-known/sci/archive.json']);     -- submit_second_location_same_id
  perform t.eq((select count(*) from sciscape_private.publications), 1::bigint, 'publication_ids 1');
  perform t.eq((select count(*) from sciscape_private.locations), 2::bigint, 'location_registrations 2');
  perform t.eq(jsonb_array_length(sciscape_private.lookup_sources(p.id) -> 'descriptors'), 2, 'both served');
end $$;

-- scenario: submission-retry-idempotent  expected {location_registrations: 1}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  r1 jsonb;
  r2 jsonb;
begin
  perform pg_temp.reset();
  r1 := t.submit(p);                                                          -- submit_location
  -- lose_success_response: the client never sees r1.
  r2 := t.submit(p);                                                          -- repeat_same_submission
  perform t.eq((select count(*) from sciscape_private.locations), 1::bigint, 'location_registrations 1');
  perform t.eq(r2 ->> 'status', r1 ->> 'status', 'same status on retry');
  perform t.eq((r2 ->> 'http_status')::int, 200, 'retry is 200');
end $$;

-- scenario: submission-unsigned-account-hint  expected {association_verified: false}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  r jsonb;
begin
  perform pg_temp.reset();
  -- submit_location_with_unverified_account_hint: the hint never reaches the
  -- database as evidence; only verified claim ids do.
  r := t.submit(p);
  perform t.eq(r ->> 'reason', 'no_qualifying_association', 'hint does not admit');
  perform t.eq((select count(*) from sciscape_private.account_claims), 0::bigint, 'association_verified false');
  perform t.eq(sciscape_private.reusable_account_claims((select key_x from fx)), '[]'::jsonb, 'no reusable association');
end $$;

-- scenario: timestamp-acquisition-fails  expected {catalog_entry: retained}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  j record;
  r jsonb;
begin
  perform pg_temp.reset();
  perform t.submit(p, p_claims => array[pg_temp.fixture_claim()]);           -- admit_publication
  select * into j from sciscape_private.claim_jobs('timestamp', 1, 60);
  perform t.eq(j.work_key, 'timestamp:' || p.id, 'timestamp job claimed');
  r := sciscape_private.fail_job(j.id, j.lease_token, 'TSA unavailable: 503', true);  -- timestamp_authority_unavailable
  perform t.eq(r ->> 'state', 'pending', 'job retried later');
  perform t.assert((r ->> 'next_attempt_at')::timestamptz > clock_timestamp() + interval '20 seconds', 'backoff applied');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = p.id), 1::bigint, 'catalog_entry retained');
  perform t.assert(sciscape_private.timestamp_file(p.id) is null, 'no proof yet');
end $$;

-- scenario: timestamp-before-revocation  expected {new_admission: reject, reason: revoked_key}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
  r jsonb;
  c bigint;
begin
  perform pg_temp.reset();
  c := pg_temp.fixture_claim();
  -- verify_earlier_timestamp: a proof for an unadmitted publication cannot be
  -- retained and, under SCI protocol 5.3, could not override revocation anyway.
  r := sciscape_private.record_timestamp_proof(sha256((select signature from fx)), '\x3082', '2026-01-01T00:00:00Z', 'TSA', 'submission');
  perform t.eq((r ->> 'http_status')::int, 404, 'proof for unadmitted publication not retained');
  perform sciscape_private.record_revocation((select rev_record from fx), (select rev_sig from fx));  -- verify_revocation
  r := t.submit(p, p_claims => array[c]);                                     -- attempt_admission
  perform t.eq(r ->> 'status', 'locations_recorded', 'new_admission reject');
  perform t.eq(r ->> 'reason', 'revoked_key', 'reason revoked_key');
end $$;

-- scenario: timestamp-lookup-404  expected {timestamp_status: unknown, must_not_infer: no_timestamp_exists}
do $$
declare
  p t.pub := pg_temp.fixture_pub();
begin
  perform pg_temp.reset();
  perform t.submit(p, p_claims => array[pg_temp.fixture_claim()]);
  -- lookup_timestamp_404: null (404) means "none retained", not "none exists".
  perform t.assert(sciscape_private.timestamp_file(p.id) is null, 'timestamp lookup 404');
  perform t.assert(sciscape_private.timestamp_file(repeat('0', 64)) is null, 'unknown publication 404');
end $$;
