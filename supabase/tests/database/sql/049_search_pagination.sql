-- A cursor must survive changes to other papers' visibility, including its anchor.
do $$
declare
  pub t.pub;
  first_page jsonb;
  next_page jsonb;
  account_page jsonb;
  saved jsonb;
  stamp timestamptz := now();
  expected_ids text[] := '{}';
  actual_ids text[];
begin
  for i in 1..30 loop
    pub := t.admit('page-' || i, 'pagination', '{"title":"Photon transport"}');
    perform t.backdate(pub.id, stamp - i * interval '1 second');
    if i > 20 then expected_ids := array_append(expected_ids, pub.id); end if;
  end loop;
  first_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon','sort','relevance','asOf',stamp));
  saved := first_page -> 19;
  perform sciscape_private.block('publication', first_page #>> '{0,id}', 'test', 'tests');
  perform sciscape_private.block('publication', first_page #>> '{1,id}', 'test', 'tests');
  perform sciscape_private.block('publication', saved ->> 'id', 'test', 'tests');
  next_page := sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon','sort','relevance','asOf',stamp,
    'after', jsonb_build_object('id', saved ->> 'id', 'count', saved -> 'sort_value', 'accepted_at', saved ->> 'accepted_at')));
  select array_agg(r ->> 'id' order by n) into actual_ids
    from jsonb_array_elements(next_page) with ordinality as result(r,n);
  perform t.eq(actual_ids, expected_ids, 'all remaining papers appear exactly once after moderation');
  account_page := sciscape_worker_v1.search_catalog(jsonb_build_object('account','domain:lab.example','sort','latest','asOf',stamp,
    'after', jsonb_build_object('id', saved ->> 'id', 'count', 0, 'accepted_at', saved ->> 'accepted_at')));
  select array_agg(r ->> 'id' order by n) into actual_ids
    from jsonb_array_elements(account_page) with ordinality as result(r,n);
  perform t.eq(actual_ids, expected_ids, 'newest account search keeps the same continuation after moderation');
  perform t.eq(next_page #>> '{0,sort_value}', first_page #>> '{20,sort_value}', 'unseen paper retains its score');
  perform sciscape_private.clear_block('publication', first_page #>> '{0,id}', 'test', 'tests');
  perform t.eq(sciscape_worker_v1.search_catalog(jsonb_build_object('q','photon','sort','relevance','asOf',stamp,
    'after', jsonb_build_object('id', saved ->> 'id', 'count', saved -> 'sort_value', 'accepted_at', saved ->> 'accepted_at'))),
    next_page, 'unblocking an earlier paper does not repeat results');
end $$;

-- Total citation counts are closed at the initial page's timestamp, on every page.
do $$
declare
  target t.pub;
  source t.pub;
  stamp timestamptz := now() - interval '1 hour';
  rows jsonb;
begin
  target := t.admit('citation-target', 'citation-test');
  perform t.backdate(target.id, stamp - interval '2 hours');
  for i in 1..3 loop
    source := t.admit('citation-source-' || i, 'citation-test',
      jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || target.id))),
      'lab.example', array['sci:sha256:' || target.id]);
    perform t.backdate(source.id, stamp + (i - 2) * interval '30 minutes');
  end loop;
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('prefix',left(target.id,63),'sort','cited','asOf',stamp));
  perform t.eq((rows #>> '{0,sort_value}')::int, 2, 'total citations include sources at/before snapshot only');
end $$;
