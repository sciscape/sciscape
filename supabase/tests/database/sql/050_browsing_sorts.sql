-- Added-to-catalog filters select papers; they do not narrow citation counts.
do $$
declare
  stamp timestamptz := now();
  recent t.pub := t.admit('recent-paper', 'browse-author');
  older t.pub := t.admit('older-paper', 'browse-author');
  source t.pub;
  rows jsonb;
  params jsonb;
  mode text;
begin
  perform t.backdate(recent.id, stamp - interval '2 hours');
  perform t.backdate(older.id, stamp - interval '10 days');
  for i in 1..2 loop
    source := t.admit('browse-citation-' || i, 'browse-citer',
      jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || recent.id))),
      'citer.example', array['sci:sha256:' || recent.id]);
    perform t.backdate(source.id, stamp - case when i = 1 then interval '10 days' else interval '1 hour' end);
  end loop;
  params := jsonb_build_object('key', t.key_x('browse-author'), 'since', stamp - interval '1 day', 'asOf', stamp);
  rows := sciscape_worker_v1.search_catalog(params || '{"sort":"cited"}');
  perform t.eq(jsonb_array_length(rows), 1, 'only recently admitted paper is included');
  perform t.eq(rows #>> '{0,id}', recent.id, 'recent paper selected');
  perform t.eq((rows #>> '{0,sort_value}')::int, 2, 'total count includes older citations outside admission filter');
  foreach mode in array array['cited24h', 'cited48h', 'cited7d'] loop
    perform t.eq(sciscape_worker_v1.search_catalog(params || jsonb_build_object('sort', mode)), rows,
      mode || ' is an alias for total citations');
  end loop;
end $$;

-- Top rated uses net votes, including for clients with the retired sort name.
do $$
declare
  positive t.pub := t.admit('positive-paper', 'rating-author');
  mixed t.pub := t.admit('mixed-paper', 'rating-author');
  claim_id bigint;
  target_id text;
  voter text;
  rows jsonb;
  params jsonb := jsonb_build_object('key', t.key_x('rating-author'));
begin
  -- positive: +1; mixed: +2/-2. Positive must win despite fewer upvotes.
  for i in 1..5 loop
    voter := 'rating-voter-' || i;
    claim_id := t.add_claim(voter, 'domain', 'voter-' || i || '.example');
    target_id := case when i = 1 then positive.id else mixed.id end;
    perform sciscape_private.record_vote(convert_to(jsonb_build_object(
      'schema', 'sciscape-vote/0.1', 'public_key', t.jwk(voter), 'target', 'sci:sha256:' || target_id,
      'value', case when i <= 3 then 1 else -1 end, 'revision', 1, 'reason', 'Test rating')::text, 'UTF8'),
      t.sig(voter), array[claim_id]);
  end loop;
  rows := sciscape_worker_v1.search_catalog(params || '{"sort":"rated"}');
  perform t.eq(rows #>> '{0,id}', positive.id, 'net rating beats positive vote count');
  perform t.eq((rows #>> '{0,sort_value}')::int, 1, 'top rated score is net votes');
  perform t.eq((rows #>> '{1,sort_value}')::int, 0, 'downvotes offset upvotes');
  perform t.eq(sciscape_worker_v1.search_catalog(params || '{"sort":"upvoted"}'), rows,
    'retired upvoted sort maps to net rating');
end $$;
