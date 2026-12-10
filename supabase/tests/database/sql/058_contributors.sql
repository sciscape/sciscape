-- Publisher directory follows public paper visibility and exact account searches.
do $$
declare
  first_paper t.pub := t.admit('first', 'first-key', p_domain => 'shared.example');
  second_paper t.pub := t.admit('second', 'second-key', p_domain => 'shared.example');
  hidden t.pub := t.admit('hidden', 'hidden-key', p_domain => 'hidden.example');
  pending t.pub := t.make_pub('pending', 'pending-key');
  result jsonb;
  named_claim bytea;
  claim_id bigint;
begin
  perform t.backdate(first_paper.id, '2020-01-01'::timestamptz);
  perform t.admit('campaign-only', 'campaign-key', '{"categories":[{"scheme":"sciscape","code":"campaign"}]}', 'campaign.example');
  perform t.admit('workflow-only', 'workflow-key', '{"categories":[{"scheme":"sciscape","code":"workflow"}]}', 'workflow.example');
  perform t.admit('prompt-only', 'prompt-key', '{"categories":[{"scheme":"sciscape","code":"prompt"}]}', 'prompt.example');
  perform t.submit(pending);
  perform t.add_claim('pending-key', 'github', 'pending');
  perform sciscape_private.block('publication', hidden.id, 'test', 'op');
  perform t.add_claim('first-key', 'github', 'researcher');
  perform t.add_claim('second-key', 'github', 'researcher');
  perform t.add_claim('first-key', 'huggingface', 'ResearchLab');
  perform t.assert(sciscape_worker_v1.catalog_contributors() is null, 'a block immediately withdraws the old snapshot');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'block can trigger a refresh inside five minutes');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(jsonb_array_length(result), 3, 'deduplicate accounts across keys and include current-only associations');
  perform t.assert(result @> '[{"account":{"type":"domain","id":"shared.example"}}]', 'includes old papers');
  perform t.assert(not result @> '[{"account":{"id":"hidden.example"}}]', 'blocked paper publisher absent');

  perform sciscape_private.record_revocation(t.revocation('unpublished-key'), t.sig('unpublished-key'));
  perform sciscape_private.record_account_check_failure(t.key_x('pending-key'), 'github', 'pending');
  perform sciscape_private.block('source', 'https://exact.example/a.json', 'test', 'op');
  perform sciscape_private.block('requester', '203.0.113.0/24', 'test', 'op');
  perform t.assert(not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot like 'contributors%'),
    'unrelated claim, revocation and block records do not invalidate the directory');
  perform t.eq(sciscape_worker_v1.catalog_contributors(), result, 'unrelated records leave the directory available');
  perform sciscape_private.clear_block('publication', hidden.id, 'test', 'op');
  perform t.eq(sciscape_worker_v1.catalog_contributors(), result, 'a clear keeps the old visible subset until refresh');
  perform sciscape_private.block('publication', hidden.id, 'test', 'op');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refresh after restoring the block');

  named_claim := convert_to((convert_from(t.claim('first-key', 'github', 'researcher'), 'UTF8')::jsonb || '{"name":"Ada"}'::jsonb)::text, 'UTF8');
  perform sciscape_private.record_provider_claim(named_claim, t.sig('named'), now());
  select id into claim_id from sciscape_private.account_claims where claim = named_claim;
  perform t.assert(not sciscape_private.refresh_catalog_contributors(), 'a claim addition respects the refresh interval');
  update sciscape_private.catalog_contributors_cache set updated_at = clock_timestamp() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'a claim change marks the directory dirty');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(result #>> '{0,name}', 'Ada', 'declared name is shown and determines alphabetical order');
  update sciscape_private.account_claims set invalidated_at = now() where id = claim_id;
  perform t.assert(sciscape_private.cache_versions() ->> 'contributors_snapshot_available' = 'false', 'edge version hides the withdrawn directory');
  perform t.assert(sciscape_worker_v1.catalog_contributors() is null, 'invalidated names immediately withdraw the snapshot');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes after claim invalidation');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.assert(not result @> '[{"name":"Ada"}]', 'invalidated display name is not used');

  update sciscape_private.account_claims set expires_at = now() - interval '1 day'
   where account_type = 'domain' and account_id = 'shared.example';
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes a visibility change');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.assert(result @> '[{"account":{"type":"domain","id":"shared.example"}}]', 'expired admission account retained');
  perform sciscape_private.block('key', first_paper.key_x, 'test', 'op');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes a visibility change');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(jsonb_array_length(result), 2, 'blocked key loses its exclusive accounts');
  perform sciscape_private.block('key', second_paper.key_x, 'test', 'op');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes a visibility change');
  perform t.eq(sciscape_worker_v1.catalog_contributors(), '[]'::jsonb, 'empty when no public papers remain');
end $$;

-- The clock can change eligibility without any write or dirty marker.
select t.admit('expiry', 'expiry-key', p_domain => 'expiry.example');
select t.add_claim('expiry-key', 'github', 'short-lived', clock_timestamp() + interval '3 seconds');
update sciscape_private.catalog_contributors_cache set updated_at = clock_timestamp() - interval '6 minutes';
select t.assert(sciscape_private.refresh_catalog_contributors(), 'publishes the newly admitted account');
select t.assert(sciscape_worker_v1.catalog_contributors() @> '[{"account":{"id":"short-lived"}}]', 'current-only account is initially published');
select pg_sleep_until((select next_expiry from sciscape_private.catalog_contributors_cache));
update sciscape_private.catalog_contributors_cache set updated_at = clock_timestamp() - interval '6 minutes';
select t.assert(sciscape_private.refresh_catalog_contributors(), 'expiry refreshes a clean snapshot');
select t.assert(not (sciscape_worker_v1.catalog_contributors() @> '[{"account":{"id":"short-lived"}}]'), 'expired current-only account is removed');
select sciscape_private.record_revocation(t.revocation('expiry-key'), t.sig('expiry-key-revocation'));
select t.assert(sciscape_worker_v1.catalog_contributors() is null, 'a contributor revocation withdraws the current snapshot');
select t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes a contributor revocation');
select sciscape_private.record_revocation(t.revocation('expiry-key'), t.sig('expiry-key-revocation'));
select t.assert(sciscape_worker_v1.catalog_contributors() is not null, 'a duplicate revocation leaves the refreshed directory available');
select t.assert(t.denied('anon', 'select sciscape_private.refresh_catalog_contributors()'), 'public callers cannot refresh the directory');
select t.assert(t.denied('service_role', 'select sciscape_private.compute_catalog_contributors()'), 'API service role cannot aggregate the directory');

-- Public read access is intentional; no write or private-table access is needed.
set role anon;
select sciscape_worker_v1.catalog_contributors();
reset role;
