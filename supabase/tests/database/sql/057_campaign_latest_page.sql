do $$
declare
  charter t.pub;
  target_key text;
  current_paper t.pub;
  ids text[] := '{}';
  expected_ids text[];
  rows jsonb;
  as_of timestamptz := now();
begin
  perform sciscape_private.upsert_campaign_field('latest-test', 'Latest test', '', 200);
  perform sciscape_private.set_campaign_field_subject('latest-test', 'custom', 'latest', true);
  charter := t.admit('latest-field-charter', 'latest-editor',
    '{"title":"Campaign: Latest field fixture","categories":[{"scheme":"sciscape","code":"campaign"}]}'::jsonb);
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', charter.id, 'latest-test', 'fixture for dual matches', 'test');
  target_key := 'sci:sha256:' || charter.id;
  for i in 1..25 loop
    current_paper := t.admit('latest-field-' || i, 'latest-publisher',
      jsonb_build_object('title', 'Paged field paper',
                         'categories', '[{"scheme":"custom","code":"latest"}]'::jsonb,
                         'citations', jsonb_build_array(jsonb_build_object('target', target_key))),
      p_target_keys => array[target_key]);
    ids := array_append(ids, current_paper.id);
  end loop;
  perform sciscape_private.block('publication', ids[1], 'hide one fixture', 'test');
  select array_agg(id order by id desc) into expected_ids from unnest(ids[2:25]) id;

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', 'latest-test', 'asOf', as_of, 'sort', 'latest'));
  perform t.eq((select array_agg(r ->> 'id' order by ord)
                from jsonb_array_elements(rows) with ordinality as x(r, ord)),
    expected_ids[1:21], 'date-index path returns 20 visible papers plus lookahead in digest order');
  perform t.eq(rows #>> '{0,match_reasons,subjects,0,code}', 'latest', 'date-index path preserves subject match reasons');
  perform t.eq(rows #>> '{0,match_reasons,campaigns,0,cited_id}', charter.id, 'date-index path preserves citation match reasons');

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', 'latest-test', 'asOf', as_of, 'sort', 'latest',
    'after', jsonb_build_object('accepted_at', as_of, 'id', expected_ids[20], 'count', 0)
  ));
  perform t.eq((select array_agg(r ->> 'id' order by ord)
                from jsonb_array_elements(rows) with ordinality as x(r, ord)),
    expected_ids[21:24], 'fallback returns the rest of the page with the same visibility and cursor');
end
$$;
