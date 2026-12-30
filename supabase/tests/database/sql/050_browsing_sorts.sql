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

-- Exercise the real submission path below the signature-verifying Edge Function.
create function t.rate(p_id text, scores int[], rev int default 1, model text default 'gpt-6.2-sol',
                       signer text default 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY')
returns void language plpgsql as $$
declare
  result jsonb;
  dimensions jsonb;
begin
  select jsonb_object_agg(label, jsonb_build_object('score', scores[i], 'reason', 'Test'))
    into dimensions from unnest(array['consequence','surprise','leverage','insight','wow']) with ordinality d(label,i);
  result := sciscape_private.record_rating(convert_to(jsonb_build_object(
    'schema', 'sciscape-rating/0.1', 'public_key', t.jwk('rater') || jsonb_build_object('x', signer),
    'target', 'sci:sha256:' || p_id, 'revision', rev, 'run_id', gen_random_uuid(), 'assessed_at', now(),
    'assessment', jsonb_build_object('rubric', 'discovery/0.1', 'model', model, 'scores', dimensions)
  )::text, 'UTF8'), t.sig('rater'), '127.0.0.1');
  perform t.eq(result->>'http_status', '201', 'rating accepted');
end $$;

do $$
declare
  a t.pub := t.admit('older-discovery', 'rating-author');
  b t.pub := t.admit('newer-discovery', 'rating-author');
  c t.pub := t.admit('unrated', 'rating-author');
  rows jsonb;
  params jsonb := jsonb_build_object('key', t.key_x('rating-author'), 'sort', 'rated');
  voter bigint := t.add_claim('voter', 'domain', 'voter.example');
begin
  perform t.backdate(a.id, now() - interval '3 days');
  perform t.backdate(b.id, now() - interval '2 days');
  perform sciscape_private.record_vote(convert_to(jsonb_build_object(
    'schema', 'sciscape-vote/0.1', 'public_key', t.jwk('voter'), 'target', 'sci:sha256:' || c.id,
    'value', 1, 'revision', 1, 'reason', 'Test vote')::text, 'UTF8'), t.sig('voter'), array[voter]);
  perform t.rate(c.id, array[4,4,4,4,4], 1, 'other-model');
  perform t.rate(c.id, array[4,4,4,4,4], 1, 'gpt-6.2-sol', 'jaBl6dC9dH19q73VBwSSwYF7L0UF_aeoT0XZaDlb6tI');
  perform t.rate(a.id, array[0,0,0,0,0]);
  perform t.rate(b.id, array[0,0,0,0,0]);
  rows := sciscape_worker_v1.search_catalog(params);
  perform t.eq(rows #>> '{0,id}', b.id, 'newest first on ties');
  perform t.eq(rows #>> '{1,id}', a.id, 'zero outranks unrated');
  perform t.eq(rows #>> '{2,sort_value}', '-1', 'votes, other models and replicates do not rank');
  perform sciscape_private.ack_search_index_batch(sciscape_private.search_index_batch(null));
  perform t.rate(a.id, array[1,2,3,4,4], 2);
  perform t.eq(sciscape_private.search_index_batch(null, true) #>> '{0,document,discovery_score}', '14',
    'a revision queues the new total for D1');
  rows := sciscape_worker_v1.search_catalog(params);
  perform t.eq(rows #>> '{0,id}', a.id, 'highest sum ranks first');
  perform t.eq(rows #>> '{0,sort_value}', '14', 'all five dimensions count');
  rows := sciscape_worker_v1.search_catalog(params || '{"sort":"voted"}');
  perform t.eq(rows #>> '{0,id}', c.id, 'Top voted ranks by net account votes');
  perform t.eq(rows #>> '{0,sort_value}', '1', 'one account upvote');
  perform t.eq(sciscape_worker_v1.search_catalog(params || '{"sort":"upvoted"}'), rows, 'legacy upvoted alias means Top voted');
  perform t.assert(not t.denied('sciscape_operator', 'select count(*) from sciscape_private.discovery_scores'),
    'operator retains read access to moderated discovery totals');
  -- Compare the indexed page with the filtered path. Include zero and unrated cursors.
  params := '{"sort":"rated","papers_only":true}'::jsonb;
  rows := sciscape_worker_v1.search_catalog(params);
  perform t.eq(rows, sciscape_private.search_catalog_unscoped(params), 'same ranked page across paths');
  perform t.eq(rows #>> '{0,id}', a.id, 'indexed page starts with top discovery');
  perform t.eq(rows #>> '{1,id}', b.id, 'zero before all unrated papers');
  params := params || jsonb_build_object('after',jsonb_build_object(
    'count',0,'id',b.id,'accepted_at',rows #>> '{1,accepted_at}'));
  perform t.eq(sciscape_worker_v1.search_catalog(params), sciscape_private.search_catalog_unscoped(params),
    'indexed keyset crosses into unrated papers');
  params := '{"sort":"rated"}'::jsonb;
  perform sciscape_private.block('publication',a.id,'hidden paper','test');
  perform t.eq(sciscape_worker_v1.search_catalog(params) #>> '{0,id}', b.id, 'blocked top paper is skipped');
  insert into sciscape_private.block_events(target_type,target_value,action,reason,operator)
    values ('key','Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY','block','test','test');
  perform t.eq(sciscape_worker_v1.search_catalog(params) #>> '{0,sort_value}', '-1', 'blocked rater cannot rank');
end $$;
