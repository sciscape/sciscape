do $$
declare
  exact_p t.pub := t.make_pub('exact-optics', 'claire', '{"title":"Photon transport through skull","abstract":"Structured light methods","keywords":["Photon  Transport","Head models"],"categories":[{"scheme":"arxiv","code":"physics.med-ph"}]}');
  abstract_p t.pub := t.make_pub('abstract-optics', 'claire', '{"title":"A layered optics reference","abstract":"Photon transport through skull","keywords":["photon transport"]}');
  semantic_p t.pub := t.make_pub('semantic-optics', 'claire', '{"title":"Light propagation in layered bone","keywords":["head models"]}');
  claim_id bigint;
  v text := '[' || '1,' || repeat('0,', 382) || '0]';
  rows jsonb;
  saved jsonb;
begin
  claim_id := (sciscape_private.record_account_claim(
    convert_to((convert_from(t.claim('claire', 'domain', 'lab.example'), 'UTF8')::jsonb
      || '{"name":"Claire Wang"}')::text, 'UTF8'), t.sig('claire')) ->> 'claim_id')::bigint;
  perform t.submit(exact_p, p_claims => array[claim_id]);
  perform t.submit(abstract_p, p_claims => array[claim_id]);
  perform t.submit(semantic_p, p_claims => array[claim_id]);
  insert into sciscape_private.search_embeddings values (semantic_p.id, v::extensions.vector(384));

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

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon transport','sort','relevance','embedding',v));
  perform t.eq(jsonb_array_length(rows), 3, 'vector retrieval adds paraphrased result');
  perform sciscape_private.block('publication', semantic_p.id, 'test', 'tests');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon transport','sort','relevance','embedding',v));
  perform t.eq(jsonb_array_length(rows), 2, 'blocked publication is absent from vector results');
  perform t.assert(t.denied('anon', 'select * from sciscape_private.search_embeddings'), 'index table remains private');
end $$;

set role anon;
select sciscape_worker_v1.search_catalog('{"q":"photon transport","sort":"relevance"}');
reset role;
