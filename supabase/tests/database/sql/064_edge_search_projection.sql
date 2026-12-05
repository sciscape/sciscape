do $$
declare
  paper t.pub := t.admit('edge-paper', 'edge-author',
    '{"title":"Search copy","categories":[{"scheme":"arxiv","code":"q-bio.NC"}]}'::jsonb);
  charter t.pub := t.admit('edge-charter', 'edge-charter-owner',
    '{"title":"Edge charter","categories":[{"scheme":"sciscape","code":"campaign"}]}'::jsonb, 'charter.example');
  citing t.pub := t.admit('edge-citing', 'edge-citing-author',
    jsonb_build_object('title', 'References a paper and a charter', 'citations', jsonb_build_array(
      jsonb_build_object('target', 'sci:sha256:' || paper.id), jsonb_build_object('target', 'sci:sha256:' || charter.id))),
    p_target_keys => array['sci:sha256:' || paper.id, 'sci:sha256:' || charter.id]);
  doc jsonb;
  rules jsonb;
begin
  perform t.assert(t.denied('anon', 'select sciscape_private.search_index_moderation()'),
    'visibility sync is private');
  perform t.assert(t.denied('anon', 'select sciscape_private.search_index_graph()'),
    'graph sync is private');
  perform t.assert(t.denied('anon', 'select sciscape_private.search_index_batch('''', true)'),
    'projection feed is private');
  select e->'document' into doc from jsonb_array_elements(sciscape_private.search_index_batch('', true)) e
    where e->>'id' = paper.id;
  perform t.eq(doc #>> '{card,id}', paper.id, 'full projection contains the canonical card');
  perform t.eq(doc #> '{card,admission_accounts}', '[{"type":"domain","id":"lab.example"}]'::jsonb, 'admission accounts match the catalog');
  perform t.assert(not (doc ? 'title'), 'the projected title is only carried inside the card');
  select e->'document' into doc from jsonb_array_elements(sciscape_private.search_index_batch('', true)) e
    where e->>'id' = citing.id;
  perform t.eq(doc->'targets', jsonb_build_array(charter.id), 'the membership index contains charter targets only');
  perform t.assert((sciscape_private.search_index_graph() -> 'campaigns') @>
    jsonb_build_array(jsonb_build_array(charter.id, charter.id, charter.key_x, 'Edge charter')),
    'graph includes the scoped campaign');
  perform sciscape_private.block('account', 'domain:lab.example', 'Edge moderation test', 'test');
  perform sciscape_private.block('source_host', '*.archive.example', 'Edge source moderation test', 'test');
  rules := sciscape_private.search_index_moderation() -> 'rules';
  perform t.assert(rules @> jsonb_build_array(jsonb_build_array('key', paper.key_x)),
    'account moderation projects signing keys even before sweeping publications');
  perform t.assert(rules @> '[["source_host","*.archive.example"]]'::jsonb,
    'source-host controls are exported');
  perform t.assert((sciscape_private.search_index_moderation()->>'observed_at')::bigint > 0, 'policy carries the observation timestamp');
end
$$;
