do $$
declare
  root t.pub := t.admit('prompt-root', 'root-owner', '{"categories":[{"scheme":"sciscape","code":"campaign"}]}');
  target text := 'sci:sha256:' || root.id;
  first t.pub;
  second t.pub;
  rows jsonb;
  revoked t.pub;
begin
  first := t.admit('prompt-one', 'prompt-author-one', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"prompt"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target),jsonb_build_object('target',target))), p_target_keys => array[target,target]);
  second := t.admit('prompt-two', 'prompt-author-two', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"prompt"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target))), p_target_keys => array[target]);
  perform t.backdate(first.id, '2020-01-01'::timestamptz);
  perform t.backdate(second.id, '2020-01-02'::timestamptz);
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('prompts',21,array[target])), 2::bigint, 'distinct publishers remain separate; repeat citations deduplicate');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('papers',51,array[target])), 0::bigint, 'packs do not appear as research papers');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('branches',13,array[target])), 0::bigint, 'packs do not create tree nodes');
  perform t.eq((select citing_papers from sciscape_catalog_v1.publications where id=root.id), 0::bigint, 'packs do not increase research-paper counts');
  perform t.assert((select campaign_activity_at=accepted_at from sciscape_catalog_v1.publications where id=root.id), 'packs do not affect research activity');
  select jsonb_agg(entry) into rows from sciscape_worker_v1.campaign_catalog('prompts',1,array[target]) entry;
  perform t.eq(rows->0->>'id', second.id, 'latest pack first');
  select jsonb_agg(entry) into rows from sciscape_worker_v1.campaign_catalog('prompts',1,array[target], '2020-01-02'::timestamptz,second.id) entry;
  perform t.eq(rows->0->>'id', first.id, 'cursor reaches older packs');
  perform sciscape_private.block('publication', first.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('prompts',21,array[target])), 1::bigint, 'hidden pack excluded');
  revoked := t.admit('prompt-revoked', 'prompt-revoked-author', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"prompt"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target))), p_target_keys => array[target]);
  perform sciscape_private.record_revocation(t.revocation('prompt-revoked-author'), t.sig('prompt-revocation'));
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('prompts',21,array[target])), 1::bigint, 'revoked prompt publisher excluded');
  perform sciscape_private.block('key', second.key_x, 'test', 'op');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('prompts',21,array[target])), 0::bigint, 'blocked publisher excluded');
end $$;
