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
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(jsonb_array_length(result), 3, 'deduplicate accounts across keys and include current-only associations');
  perform t.assert(result @> '[{"account":{"type":"domain","id":"shared.example"}}]', 'includes old papers');
  perform t.assert(not result @> '[{"account":{"id":"hidden.example"}}]', 'blocked paper publisher absent');

  named_claim := convert_to((convert_from(t.claim('first-key', 'github', 'researcher'), 'UTF8')::jsonb || '{"name":"Ada"}'::jsonb)::text, 'UTF8');
  perform sciscape_private.record_provider_claim(named_claim, t.sig('named'), now());
  select id into claim_id from sciscape_private.account_claims where claim = named_claim;
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(result #>> '{0,name}', 'Ada', 'declared name is shown and determines alphabetical order');
  update sciscape_private.account_claims set invalidated_at = now() where id = claim_id;
  result := sciscape_worker_v1.catalog_contributors();
  perform t.assert(not result @> '[{"name":"Ada"}]', 'invalidated display name is not used');

  update sciscape_private.account_claims set expires_at = now() - interval '1 day'
   where account_type = 'domain' and account_id = 'shared.example';
  result := sciscape_worker_v1.catalog_contributors();
  perform t.assert(result @> '[{"account":{"type":"domain","id":"shared.example"}}]', 'expired admission account retained');
  perform sciscape_private.block('key', first_paper.key_x, 'test', 'op');
  result := sciscape_worker_v1.catalog_contributors();
  perform t.eq(jsonb_array_length(result), 2, 'blocked key loses its exclusive accounts');
  perform sciscape_private.block('key', second_paper.key_x, 'test', 'op');
  perform t.eq(sciscape_worker_v1.catalog_contributors(), '[]'::jsonb, 'empty when no public papers remain');
end $$;

-- Public read access is intentional; no write or private-table access is needed.
set role anon;
select sciscape_worker_v1.catalog_contributors();
reset role;
