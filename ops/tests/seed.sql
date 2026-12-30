-- Representative records for the backup/restore round trip (uses test helpers).
do $$
declare
  target t.pub := t.admit('ops-target', 'k-ops-target',
    '{"title":"Campaign: Archive fixture","keywords":["ops"],"categories":[{"scheme":"sciscape","code":"campaign"}]}');
  citing t.pub := t.admit('ops-citing', 'k-ops-citing',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id,
      'relations', jsonb_build_array('supports'), 'reason', E'Line one\nline two, "quoted"'))),
    p_target_keys => array['sci:sha256:' || target.id]);
  blocked t.pub := t.admit('ops-blocked', 'k-ops-blocked', p_domain => 'evil.example');
  lookup t.pub := t.make_pub('ops-lookup', 'k-ops-lookup');
  voter_claim bigint := t.add_claim('ops-voter', 'domain', 'reviewer.example');
  r jsonb;
begin
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', target.id, 'physics', 'archive fixture', 'op');
  perform sciscape_private.record_vote(convert_to(jsonb_build_object(
    'schema', 'sciscape-vote/0.1', 'public_key', t.jwk('ops-voter'),
    'target', 'sci:sha256:' || target.id, 'value', -1, 'revision', 1,
    'reason', E'Vote reason, with\nmultiple lines')::text, 'UTF8'), t.sig('ops-voter'), array[voter_claim]);
  -- Both restore paths must preserve retirement instead of reactivating the seed.
  update sciscape_private.rating_grants set retired_at = clock_timestamp()
    where id = '0c00133d-0693-4330-960e-3f2b4620f407';
  if not found then raise exception 'missing initial discovery grant'; end if;
  update sciscape_private.rating_grants set retired_at = clock_timestamp()
    where id = '105a149f-a449-4dd7-bffd-cab707431b69';
  if not found then raise exception 'missing replicate discovery grant'; end if;
  insert into sciscape_private.rating_grants(key_x, rubric, rater_name)
    values (t.jwk('ops-rater') ->> 'x', 'discovery/0.1', 'Discovery Rater');
  for i in 1..2 loop
    r := sciscape_private.record_rating(convert_to(jsonb_build_object(
      'schema', 'sciscape-rating/0.1', 'public_key', t.jwk('ops-rater'),
      'target', 'sci:sha256:' || target.id, 'revision', i, 'run_id', gen_random_uuid(),
      'assessed_at', '2026-12-24T00:00:00Z', 'assessment', jsonb_build_object(
        'rubric', 'discovery/0.1', 'model', 'fixture',
        'scores', (select jsonb_object_agg(d, jsonb_build_object('score', i, 'reason', 'Test rating'))
          from unnest(array['consequence','surprise','leverage','insight','wow']) d)))::text, 'UTF8'),
      t.sig('ops-rater'), null);
    if r ->> 'http_status' is distinct from '201' then raise exception 'rating fixture failed: %', r; end if;
  end loop;
  r := sciscape_private.record_rating_details(jsonb_build_array(jsonb_build_object(
    'record_base64', encode(convert_to(jsonb_build_object(
      'schema', 'sciscape-rating-details/0.1', 'public_key', t.jwk('ops-rater'), 'rating_id', r ->> 'id',
      'hook', 'Example', 'demonstration', 'Example', 'low_confidence', '[]'::jsonb,
      'findings', '[{"id":"F1","claim":"Test","source":"Results","evidence_quote":"sample evidence",
        "estimates":{"consequence":2,"surprise":2,"leverage":2,"insight":2,"wow":2}}]'::jsonb
    )::text, 'UTF8'), 'base64'), 'signature_base64', encode(t.sig('ops-rater'), 'base64'))), null);
  if r ->> 'ok' is distinct from 'true' then raise exception 'details fixture failed: %', r; end if;
  perform t.submit(lookup, array['https://a.example/archive.json', 'https://b.example/archive.json']);
  perform sciscape_private.record_location_check(lookup.id, 'https://b.example/archive.json', 'missing', '404');
  perform sciscape_private.record_revocation(t.revocation('k-ops-citing'), t.sig('ops-rev'));
  perform sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3082000101', now(), 'FreeTSA', 'job', '{"status":"granted"}');
  perform sciscape_private.block('account', 'domain:evil.example', 'abuse', 'op');
  perform sciscape_private.block('publication', lookup.id, 'review', 'op');
  perform sciscape_private.clear_block('publication', lookup.id, 'resolved', 'op');
  perform sciscape_private.block('domain_pattern', '*.spam.example', 'pattern', 'op');
  perform sciscape_private.record_report(target.id, 'content', null, E'Multi-line\ncomplaint');
  perform sciscape_private.record_report(lookup.id, 'mirror_failure', 'https://a.example/archive.json', 'cors_failed');
  -- Transient state that must not be backed up.
  perform sciscape_private.acquire_verification_lock(repeat('e', 64), 60);
  perform sciscape_private.rate_limit_take('submit:192.0.2.1', 1000);
  update sciscape_private.settings set value = '"2026-11-08"' where key = 'policy_version';
end $$;
