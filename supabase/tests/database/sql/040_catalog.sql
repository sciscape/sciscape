-- Catalog views: fields, search, citations, counts, windows, totals, sitemaps.

do $$
declare
  target t.pub := t.admit('target', 'k-target',
    '{"categories":[{"scheme":"arxiv","code":"cs.LG"}],"keywords":["spikes","decoding"],"display":[{"path":"files/a.png","caption":"Fig"}]}',
    p_domain => 'lab.example');
  s1 t.pub;
  s2 t.pub;
  s3 t.pub;
  lookup_only t.pub := t.make_pub('lo', 'k-lo');
  row record;
begin
  -- Three citing publications: s1 cites twice (counts once), s2 recent, s3 old.
  s1 := t.admit('s1', 'k-s1',
    jsonb_build_object('citations', jsonb_build_array(
      jsonb_build_object('target', 'sci:sha256:' || target.id, 'relations', jsonb_build_array('supports')),
      jsonb_build_object('target', 'sci:sha256:' || target.id, 'relations', jsonb_build_array('uses')))),
    p_target_keys => array['sci:sha256:' || target.id, 'sci:sha256:' || target.id]);
  s2 := t.admit('s2', 'k-s2',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id))),
    p_target_keys => array['sci:sha256:' || target.id]);
  s3 := t.admit('s3', 'k-s3',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id))),
    p_target_keys => array['sci:sha256:' || target.id]);
  perform t.backdate(s1.id, now() - interval '30 hours');
  perform t.backdate(s3.id, now() - interval '10 days');
  perform t.submit(lookup_only);

  select * into row from sciscape_catalog_v1.publications where id = target.id;
  perform t.eq(row.title, 'Title target', 'title');
  perform t.eq(row.abstract, 'Abstract target', 'abstract');
  perform t.eq(row.public_key, t.jwk('k-target'), 'public_key');
  perform t.eq(row.categories, '[{"scheme":"arxiv","code":"cs.LG"}]'::jsonb, 'categories');
  perform t.eq(row.keywords, '["spikes","decoding"]'::jsonb, 'keywords');
  perform t.eq(row.display, '[{"path":"files/a.png","caption":"Fig"}]'::jsonb, 'display');
  perform t.eq(row.admission_accounts, '[{"type":"domain","id":"lab.example"}]'::jsonb, 'admission_accounts');
  perform t.eq(row.current_accounts, '[{"type":"domain","id":"lab.example"}]'::jsonb, 'current_accounts');
  perform t.assert(row.association_checked_at is not null, 'association_checked_at');
  perform t.eq(row.revoked, false, 'revoked false');
  perform t.eq(row.descriptors, '["https://archive.example/.well-known/sci/archive.json"]'::jsonb, 'descriptors');
  perform t.eq(row.source_status #>> '{0,status}', 'ok', 'source_status');
  perform t.eq(row.citing_publications, 3::bigint, 'citing_publications counts each source once');
  perform t.eq(row.citing_publications_24h, 1::bigint, '24h window');
  perform t.eq(row.citing_publications_48h, 2::bigint, '48h window');
  perform t.eq(row.citing_publications_7d, 2::bigint, '7d window');

  -- Search (plfts simple), categories containment, accounts containment.
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where search_text @@ plainto_tsquery('simple', 'spikes decoding')), 1::bigint, 'search keywords');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where search_text @@ plainto_tsquery('simple', 'Title')), 4::bigint, 'search titles');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where categories @> '[{"scheme":"arxiv","code":"cs.LG"}]'), 1::bigint, 'category pair');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where categories @> '[{"scheme":"arxiv","code":"cs.lg"}]'), 0::bigint, 'category exact');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where admission_accounts @> '[{"type":"domain","id":"lab.example"}]'), 4::bigint, 'account filter');

  -- Lookup-only never appears in catalog views.
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = lookup_only.id), 0::bigint, 'lookup-only excluded');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications), 4::bigint, 'four catalog entries');

  -- Citations view and counts.
  perform t.eq((select count(*) from sciscape_catalog_v1.citations where target_key = 'sci:sha256:' || target.id), 4::bigint, 'four citation rows');
  perform t.eq((select count(*) from sciscape_catalog_v1.citations where relations @> '{supports}'), 1::bigint, 'relations containment');
  perform t.eq((select count from sciscape_catalog_v1.citation_counts where target_key = 'sci:sha256:' || target.id), 3::bigint, 'citation_counts distinct sources');
  perform t.eq((select count(*) from sciscape_catalog_v1.citation_counts where target_key = 'sci:sha256:' || repeat('0', 64)), 0::bigint, 'unknown target []');
  perform t.refresh_totals();
  perform t.eq((select publications from sciscape_catalog_v1.totals), 4::bigint, 'totals publications');
  perform t.eq((select citations from sciscape_catalog_v1.totals), 3::bigint, 'totals distinct citation pairs');

  -- Blocking a citing source removes it from counts and windows.
  perform sciscape_private.block('publication', s2.id, 'test', 'op');
  perform t.eq((select citing_publications from sciscape_catalog_v1.publications where id = target.id), 2::bigint, 'blocked source not counted');
  perform t.eq((select citing_publications_24h from sciscape_catalog_v1.publications where id = target.id), 0::bigint, 'blocked source not in window');
  perform t.refresh_totals();
  perform t.eq((select citations from sciscape_catalog_v1.totals), 2::bigint, 'totals exclude blocked source');
  perform sciscape_private.clear_block('publication', s2.id, 'test', 'op');

  -- Sitemaps.
  perform t.eq(sciscape_private.sitemap_shards(2) #>> '{0,count}', '2', 'shard 0 count');
  perform t.eq(jsonb_array_length(sciscape_private.sitemap_shards(2)), 2, 'two shards of 2');
  perform t.eq((select count(*) from sciscape_private.sitemap_entries(1, 2)), 2::bigint, 'entries in shard 1');
  perform t.eq((select id from sciscape_private.sitemap_entries(0, 2) limit 1), s3.id, 'oldest first');

  -- Timestamp proofs: bounded, dedup by bytes, served concatenated.
  perform t.eq(sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3001', now(), 'FreeTSA', 'job') ->> 'status', 'retained', 'retain 1');
  perform t.eq(sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3001', now(), 'FreeTSA', 'submission') ->> 'status', 'already_retained', 'dedup');
  perform sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3002', now(), 'FreeTSA', 'job');
  perform sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3003', now(), 'FreeTSA', 'job');
  perform sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3004', now(), 'FreeTSA', 'job');
  perform t.eq(sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3005', now(), 'FreeTSA', 'job') ->> 'status', 'limit_reached', 'bounded at 4');
  perform t.eq(sciscape_private.timestamp_file(target.id), '\x3001300230033004'::bytea, 'concatenated proofs');
  perform t.eq(sciscape_private.timestamp_proof_count(sha256(target.signature)), 4, 'proof count');
  perform t.eq(sciscape_private.publication_signature(target.id), target.signature, 'publication signature');
  perform t.assert(sciscape_private.publication_signature(lookup_only.id) is null, 'no signature for lookup-only');
  perform t.eq(sciscape_worker_v1.timestamp_file(target.id), encode('\x3001300230033004'::bytea, 'base64'), 'worker base64');

  -- Revocation timestamp proofs served as revocation.json.sig.tsr.
  perform sciscape_private.record_revocation(t.revocation('k-s3'), t.sig('rev-s3'));
  perform t.eq(sciscape_private.record_timestamp_proof(sha256(t.sig('rev-s3')), '\x30aa', now(), 'FreeTSA', 'revocation') ->> 'status', 'retained', 'revocation proof');
  perform t.eq(sciscape_private.revocation_file(t.key_x('k-s3'), 'revocation.json.sig.tsr'), '\x30aa'::bytea, 'revocation tsr served');
  perform t.assert(sciscape_private.revocation_file(t.key_x('k-s3'), 'other') is null, 'unknown file null');

  -- Rebuild derived data is a no-op on consistent data.
  perform t.eq(sciscape_private.rebuild_derived(), 0, 'derived data consistent');
  perform t.assert((sciscape_private.cache_versions() ->> 'latest_admission_at') is not null, 'cache versions');
end $$;

-- Proven time is the earliest retained proof for this exact signature, never admission time.
do $$
declare
  publication t.pub := t.admit('proven-time', 'k-proven-time');
  other t.pub := t.admit('other-proof', 'k-other-proof');
  admitted timestamptz;
  before_proof bigint;
begin
  select accepted_at into admitted from sciscape_catalog_v1.publications where id = publication.id;
  perform t.assert((select proven_at is null from sciscape_catalog_v1.publications where id = publication.id), 'no proof means null');
  before_proof := (sciscape_private.cache_versions() ->> 'latest_timestamp_proof_id')::bigint;
  perform sciscape_private.record_timestamp_proof(sha256(publication.signature), '\x3011', '2026-11-05T12:00:00Z', 'Test TSA', 'job');
  perform t.assert((sciscape_private.cache_versions() ->> 'latest_timestamp_proof_id')::bigint > before_proof, 'new proof invalidates cache');
  perform sciscape_private.record_timestamp_proof(sha256(publication.signature), '\x3012', '2026-11-01T01:02:03Z', 'Test TSA', 'submission');
  perform sciscape_private.record_timestamp_proof(sha256(other.signature), '\x3013', '2020-01-01T00:00:00Z', 'Test TSA', 'job');
  perform t.eq((select proven_at from sciscape_catalog_v1.publications where id = publication.id), '2026-11-01T01:02:03Z'::timestamptz, 'earliest proof for exact signature');
  perform t.eq((select accepted_at from sciscape_catalog_v1.publications where id = publication.id), admitted, 'admission time unchanged');
  perform sciscape_private.block('publication', publication.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = publication.id), 0::bigint, 'proof does not expose blocked record');
end $$;

-- Batch page state resolution matches single-ID publication_page_state across all states.
do $$
declare
  pub_cat t.pub := t.admit('batch-cat', 'k-batch-cat');
  pub_lo t.pub := t.make_pub('batch-lo', 'k-batch-lo');
  pub_blk t.pub := t.admit('batch-blk', 'k-batch-blk');
  unreg_blk text := repeat('e', 64);
  unknown_id text := repeat('f', 64);
  states jsonb;
begin
  perform t.submit(pub_lo);
  perform sciscape_private.block('publication', pub_blk.id, 'test', 'op');
  perform sciscape_private.block('publication', unreg_blk, 'test', 'op');

  states := sciscape_worker_v1.publication_page_states(array[pub_cat.id, pub_lo.id, pub_blk.id, unreg_blk, unknown_id, pub_cat.id]);
  perform t.eq(states ->> pub_cat.id, 'catalog', 'batch catalog state');
  perform t.eq(states ->> pub_lo.id, 'lookup_only', 'batch lookup_only state');
  perform t.eq(states ->> pub_blk.id, 'blocked', 'batch blocked state');
  perform t.eq(states ->> unreg_blk, 'blocked', 'batch unregistered blocked state');
  perform t.eq(states ->> unknown_id, 'unknown', 'batch unknown state');
  perform t.eq(sciscape_worker_v1.publication_page_states('{}'::text[]), '{}'::jsonb, 'batch empty input');
end $$;
