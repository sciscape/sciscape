do $$
declare
  paper t.pub := t.admit('search-index', 'search-index-owner',
    '{"title":"Gaia astrometry","keywords":["Star   Catalog"]}'::jsonb);
  original jsonb;
  replacement jsonb;
begin
  perform t.assert(t.denied('anon', 'select sciscape_private.search_index_batch(null)'),
    'only the sync role can read the feed');
  perform t.assert(t.denied('anon', 'select sciscape_private.ack_search_index_batch(''[]'')'),
    'only the sync role can acknowledge the feed');

  original := sciscape_private.search_index_batch(null) -> 0;
  perform t.eq(original ->> 'id', paper.id, 'an accepted publication is queued');
  perform t.eq(original #>> '{document,title}', 'Gaia astrometry', 'the feed exposes search fields');
  perform t.eq(original #> '{document,domains}', '["lab.example"]'::jsonb, 'admission domain is projected');
  perform t.eq(original #> '{document,tags}', '["star catalog"]'::jsonb, 'discovery tag matches existing normalization');
  perform t.eq(sciscape_private.search_index_batch('') #>> '{0,id}', paper.id, 'an empty cursor starts the seed');
  perform t.eq(sciscape_private.search_index_batch(paper.id), '[]'::jsonb, 'seeding uses an exclusive cursor');

  perform t.backdate(paper.id, now() - interval '1 day');
  replacement := sciscape_private.search_index_batch(null) -> 0;
  perform sciscape_private.ack_search_index_batch(jsonb_build_array(original - 'document'));
  perform t.eq(sciscape_private.search_index_batch(null) -> 0, replacement, 'a stale acknowledgement leaves the newer change');
  perform sciscape_private.block('publication', paper.id, 'Search access test', 'test');
  perform t.eq(sciscape_private.search_index_batch(null) #> '{0,document}', 'null'::jsonb,
    'blocked candidates carry no metadata');
  perform sciscape_private.ack_search_index_batch(jsonb_build_array(replacement - 'document'));
  perform t.eq(jsonb_array_length(sciscape_private.search_index_batch(null)), 1,
    'the moderation event remains pending when an older revision is acknowledged');
  perform sciscape_private.ack_search_index_batch(sciscape_private.search_index_batch(null));
  perform t.eq(sciscape_private.search_index_batch(null), '[]'::jsonb, 'an applied revision can be acknowledged');
  perform t.eq(sciscape_private.search_index_batch('') #> '{0,document}', 'null'::jsonb,
    'reconciliation also removes blocked documents');
  perform t.eq(sciscape_private.search_index_policy_version(), '0', 'one publication does not require a sweep');
  perform sciscape_private.block('key', paper.key_x, 'Search broad visibility test', 'test');
  perform t.eq(sciscape_private.search_index_policy_version(), '1', 'key moderation triggers a sweep');
end
$$;
