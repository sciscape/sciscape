do $$
declare
  root t.pub := t.admit('workflow-root', 'root-owner', '{"categories":[{"scheme":"sciscape","code":"campaign"}]}');
  target text := 'sci:sha256:' || root.id;
  paper t.pub;
  first t.pub;
  second t.pub;
  rows jsonb;
  revoked t.pub;
begin
  first := t.admit('workflow-one', 'workflow-author-one', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"workflow"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target),jsonb_build_object('target',target))), p_target_keys => array[target,target]);
  second := t.admit('workflow-two', 'workflow-author-two', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"workflow"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target))), p_target_keys => array[target]);
  perform t.backdate(first.id, '2020-01-01'::timestamptz);
  perform t.backdate(second.id, '2020-01-02'::timestamptz);
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('workflows',21,array[target])), 2::bigint, 'distinct publishers remain separate; repeat citations deduplicate');
  paper := t.admit('workflow-result', 'paper-author', jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target',target))), p_target_keys => array[target]);
  perform t.eq((select entry->>'id' from sciscape_worker_v1.campaign_catalog('papers',51,array[target]) entry), paper.id, 'the paper feed excludes workflows');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('branches',13,array[target])), 0::bigint, 'workflows do not create tree nodes');
  perform t.eq((select citing_papers from sciscape_catalog_v1.publications where id=root.id), 1::bigint, 'workflows do not increase research-paper counts');
  perform t.backdate(root.id, '2019-01-01'::timestamptz);
  perform t.backdate(paper.id, '2019-01-02'::timestamptz);
  perform t.eq((select campaign_activity_at from sciscape_catalog_v1.publications where id=root.id), '2019-01-02'::timestamptz, 'only the paper affects research activity');
  select jsonb_agg(entry) into rows from sciscape_worker_v1.campaign_catalog('workflows',1,array[target]) entry;
  perform t.eq(rows->0->>'id', second.id, 'latest workflow first');
  select jsonb_agg(entry) into rows from sciscape_worker_v1.campaign_catalog('workflows',1,array[target], '2020-01-02'::timestamptz,second.id) entry;
  perform t.eq(rows->0->>'id', first.id, 'cursor reaches older workflows');
  perform sciscape_private.record_vote(convert_to(jsonb_build_object(
    'schema', 'sciscape-vote/0.1', 'public_key', t.jwk('workflow-voter'), 'target', 'sci:sha256:' || first.id,
    'value', 1, 'revision', 1, 'reason', 'Test workflow rating')::text, 'UTF8'),
    t.sig('workflow-voter'), array[t.add_claim('workflow-voter', 'domain', 'workflow-reviewer.example')]);
  perform t.eq((select entry->>'id' from sciscape_worker_v1.campaign_catalog('workflows',1,array[target]) entry),
    first.id, 'a higher-rated older workflow ranks first even when limited to one');
  perform sciscape_private.block('publication', first.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('workflows',21,array[target])), 1::bigint, 'hidden workflow excluded');
  revoked := t.admit('workflow-revoked', 'workflow-revoked-author', jsonb_build_object('categories', '[{"scheme":"sciscape","code":"workflow"}]'::jsonb, 'citations', jsonb_build_array(jsonb_build_object('target',target))), p_target_keys => array[target]);
  perform sciscape_private.record_revocation(t.revocation('workflow-revoked-author'), t.sig('workflow-revocation'));
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('workflows',21,array[target])), 1::bigint, 'revoked prompt publisher excluded');
  perform sciscape_private.block('key', second.key_x, 'test', 'op');
  perform t.eq((select count(*) from sciscape_worker_v1.campaign_catalog('workflows',21,array[target])), 0::bigint, 'blocked publisher excluded');
end $$;
