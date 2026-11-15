-- Scores remain stable across moderation and the semantic candidate cutoff.
do $$
declare
  pub t.pub;
  vector_text text := '[' || '1,' || repeat('0,',382) || '0]';
  first_page jsonb;
  next_page jsonb;
  saved jsonb;
  stamp timestamptz := now();
  expected_ids text[] := '{}';
  actual_ids text[];
begin
  for i in 1..250 loop
    pub := t.admit('hybrid-page-' || i, 'hybrid-pagination', '{"title":"Photon transport"}');
    perform t.backdate(pub.id, stamp - i * interval '1 second');
    insert into sciscape_private.search_embeddings values (pub.id, vector_text::extensions.vector(384));
    if i between 21 and 41 then expected_ids := array_append(expected_ids, pub.id); end if;
  end loop;
  first_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon','sort','relevance','asOf',stamp,'embedding',vector_text));
  saved := first_page -> 19;
  perform sciscape_private.block('publication', first_page #>> '{0,id}', 'test', 'tests');
  perform sciscape_private.block('publication', first_page #>> '{1,id}', 'test', 'tests');
  perform sciscape_private.block('publication', saved ->> 'id', 'test', 'tests');
  next_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon','sort','relevance','asOf',stamp,'embedding',vector_text,
    'after', jsonb_build_object('id', saved ->> 'id', 'count', saved -> 'sort_value', 'accepted_at', saved ->> 'accepted_at')));
  select array_agg(r ->> 'id' order by n) into actual_ids
    from jsonb_array_elements(next_page) with ordinality as result(r,n);
  perform t.eq(actual_ids, expected_ids, 'hybrid continuation retains every remaining lexical match');
  perform t.assert(not exists (select 1 from jsonb_array_elements(next_page) r
    where r -> 'sort_value' <> saved -> 'sort_value'), 'identical papers retain identical scores across the top-200 cutoff');

  first_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','paraphrase','sort','relevance','asOf',stamp,'embedding',vector_text));
  saved := first_page -> 19;
  perform sciscape_private.block('publication', first_page #>> '{0,id}', 'test', 'tests');
  perform sciscape_private.block('publication', first_page #>> '{1,id}', 'test', 'tests');
  next_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','paraphrase','sort','relevance','asOf',stamp,'embedding',vector_text,
    'after', jsonb_build_object('id', saved ->> 'id', 'count', saved -> 'sort_value', 'accepted_at', saved ->> 'accepted_at')));
  perform t.assert(exists (select 1 from jsonb_array_elements(next_page) r
    where r ->> 'id' = first_page #>> '{20,id}'), 'semantic-only continuation does not lose its next paper');
end $$;
