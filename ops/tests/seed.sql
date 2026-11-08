-- Representative records for the backup/restore round trip (uses test helpers).
do $$
declare
  target t.pub := t.admit('ops-target', 'k-ops-target', '{"keywords":["ops"]}');
  citing t.pub := t.admit('ops-citing', 'k-ops-citing',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id,
      'relations', jsonb_build_array('supports'), 'reason', E'Line one\nline two, "quoted"'))),
    p_target_keys => array['sci:sha256:' || target.id]);
  blocked t.pub := t.admit('ops-blocked', 'k-ops-blocked', p_domain => 'evil.example');
  lookup t.pub := t.make_pub('ops-lookup', 'k-ops-lookup');
  r jsonb;
begin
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
