do $$
declare
  exact_p t.pub := t.make_pub('exact-optics', 'claire', '{"title":"Photon transport through skull","abstract":"Structured light methods","keywords":["Photon  Transport","Head models"],"categories":[{"scheme":"arxiv","code":"physics.med-ph"}]}');
  abstract_p t.pub := t.make_pub('abstract-optics', 'claire', '{"title":"A layered optics reference","abstract":"Photon transport through skull","keywords":["photon transport"]}');
  claim_id bigint;
  rows jsonb;
  saved jsonb;
begin
  claim_id := (sciscape_private.record_account_claim(
    convert_to((convert_from(t.claim('claire', 'domain', 'lab.example'), 'UTF8')::jsonb
      || '{"name":"Claire Wang"}')::text, 'UTF8'), t.sig('claire')) ->> 'claim_id')::bigint;
  perform t.submit(exact_p, p_claims => array[claim_id]);
  perform t.submit(abstract_p, p_claims => array[claim_id]);

  rows := sciscape_worker_v1.search_catalog('{"q":"photon transport","sort":"relevance"}');
  perform t.eq(jsonb_array_length(rows), 2, 'keyword retrieval');
  perform t.eq(rows #>> '{0,id}', exact_p.id, 'title match ranks above abstract match');
  saved := rows -> 0;
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('q', 'photon transport', 'sort', 'relevance',
    'after', jsonb_build_object('id', saved ->> 'id', 'count', saved -> 'sort_value', 'accepted_at', saved ->> 'accepted_at')));
  perform t.eq(jsonb_array_length(rows), 1, 'relevance cursor continues after the selected row');
  perform t.eq(rows #>> '{0,id}', abstract_p.id, 'correct continuation');

  rows := sciscape_worker_v1.search_catalog('{"publisher":"CLAIRE WAN","tags":["photon transport","head models"],"scheme":"arxiv","code":"physics.med-ph"}');
  perform t.eq(jsonb_array_length(rows), 1, 'publisher, subject and exact normalized tags compose');
  perform t.eq(rows #>> '{0,id}', exact_p.id, 'filters chose expected paper');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('since', now() + interval '1 day', 'sort', 'cited'));
  perform t.eq(rows, '[]'::jsonb, 'catalog admission window');

end $$;

do $$
declare
  github_p t.pub := t.make_pub('github-optics', 'k-search-github', '{"title":"Prism alignment guidelines"}');
  hub_p t.pub := t.make_pub('hub-optics', 'k-search-hub', '{"title":"Prism calibration","categories":[{"scheme":"arxiv","code":"physics.optics"}]}');
  github_claim bigint := t.add_claim('k-search-github', 'github', 'orbitlab');
  renewed_claim bigint := t.add_claim('k-search-github', 'github', 'orbitlab', now() + interval '31 days');
  literal_claim bigint := t.add_claim('k-search-github', 'github', 'github');
  hub_claim bigint := t.add_claim('k-search-hub', 'huggingface', 'OrbitLab');
  late_p t.pub;
  late_claim bigint;
  rows jsonb;
begin
  perform t.submit(github_p, p_claims => array[github_claim, renewed_claim, literal_claim]);
  perform t.submit(hub_p, p_claims => array[hub_claim]);
  late_p := t.admit('current-only-account', 'k-search-current-only', '{"title":"Prism assembly"}');
  late_claim := t.add_claim('k-search-current-only', 'github', 'orbitlab');
  perform t.eq((select count(*) from sciscape_private.admission_claims where publication_id = late_p.id and claim_id = late_claim),
    0::bigint, 'later verification does not edit the publication admission snapshot');

  rows := sciscape_worker_v1.search_catalog('{"account":"github:orbitlab"}');
  perform t.eq(jsonb_array_length(rows), 2, 'current and admission accounts match each publication once');
  perform t.assert(rows @> jsonb_build_array(jsonb_build_object('id', late_p.id), jsonb_build_object('id', github_p.id)),
    'matches a current claim added later and separates the same handle on a different provider');

  update sciscape_private.account_claims set invalidated_at = now() where id in (github_claim, renewed_claim);
  rows := sciscape_worker_v1.search_catalog('{"account":"github:orbitlab","q":"prism","sort":"relevance"}');
  perform t.eq(jsonb_array_length(rows), 2, 'lapsed admission evidence and current claims both compose with text filters');
  perform t.eq(sciscape_worker_v1.search_catalog('{"account":"github:github"}') #>> '{0,id}', github_p.id,
    'a literal provider-name handle remains searchable');
  perform t.eq(sciscape_worker_v1.search_catalog('{"account":"github"}'), '[]'::jsonb, 'account requires a provider and ID separator');
  rows := sciscape_worker_v1.search_catalog('{"account":"huggingface:OrbitLab","q":"prism","scheme":"arxiv","code":"physics.optics"}');
  perform t.eq(jsonb_array_length(rows), 1, 'account, text and subject filters compose');
  perform t.eq(rows #>> '{0,id}', hub_p.id, 'Hugging Face keeps exact spelling');
  perform t.eq(sciscape_worker_v1.search_catalog('{"account":"huggingface:orbitlab"}'), '[]'::jsonb, 'Hugging Face is case-sensitive');
  perform t.eq(sciscape_worker_v1.search_catalog('{"domain":"lab.example"}'),
    sciscape_worker_v1.search_catalog('{"account":"domain:lab.example"}'), 'older workers use the same domain filter');

  update sciscape_private.account_claims set expires_at = now() where id = late_claim;
  rows := sciscape_worker_v1.search_catalog('{"account":"github:orbitlab"}');
  perform t.eq(jsonb_array_length(rows), 1, 'an expired current-only claim no longer matches');
  perform t.eq(rows #>> '{0,id}', github_p.id, 'the admission claim still matches after invalidation');

  perform sciscape_private.block('publication', github_p.id, 'test', 'op');
  perform t.eq(sciscape_worker_v1.search_catalog('{"account":"github:orbitlab"}'), '[]'::jsonb, 'account filters respect visibility');
end $$;

do $$
declare
  paper t.pub;
  ranked jsonb;
  q jsonb := '{"q":"calibration","sort":"relevance"}';
begin
  perform t.assert((
    select v.attcollation = p.attcollation
    from pg_attribute v, pg_attribute p
    where v.attrelid = 'sciscape_private.catalog_search_vectors'::regclass and v.attname = 'publication_id'
      and p.attrelid = 'sciscape_private.publications'::regclass and p.attname = 'id'
  ), 'ranking lookups use the same indexed collation for publication IDs');
  paper := t.admit('stored-ranking-vector', 'stored-ranking-key', '{"title":"Calibration"}');
  ranked := sciscape_worker_v1.search_catalog(q);
  perform t.assert(ranked @> jsonb_build_array(jsonb_build_object('id', paper.id)), 'fixture is searchable');
  perform t.assert(exists (select 1 from sciscape_private.catalog_search_vectors where publication_id = paper.id),
    'admission stores the ranking vector');
  delete from sciscape_private.catalog_search_vectors where publication_id = paper.id;
  perform t.eq(sciscape_worker_v1.search_catalog(q), ranked, 'pre-backfill results and scores match');
  perform t.assert(sciscape_private.backfill_catalog_search_vectors(), 'backfill processed a bounded range');
  perform t.assert(exists (select 1 from sciscape_private.catalog_search_vectors where publication_id = paper.id),
    'backfill restores the missing ranking vector');
  perform t.eq(sciscape_worker_v1.search_catalog(q), ranked, 'backfilled results and scores match');
  perform t.assert(not sciscape_private.backfill_catalog_search_vectors(), 'backfill stops at the end');
  perform sciscape_private.block('publication', paper.id, 'hide fixture paper', 'test');
  perform t.assert(not sciscape_worker_v1.search_catalog(q) @> jsonb_build_array(jsonb_build_object('id', paper.id)),
    'a stored vector cannot expose a blocked publication');
  perform t.assert(t.denied('anon', 'select stemmed_text from sciscape_private.catalog_search_vectors'),
    'ranking data is private');
end $$;

set role anon;
select sciscape_worker_v1.search_catalog('{"q":"photon transport","sort":"relevance"}');
reset role;
