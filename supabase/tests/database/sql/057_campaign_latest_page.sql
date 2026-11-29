do $$
declare
  current_paper t.pub;
  ids text[] := '{}';
  expected_ids text[];
  rows jsonb;
  as_of timestamptz := now();
begin
  perform sciscape_private.upsert_campaign_field('latest-test', 'Latest test', '', 200);
  perform sciscape_private.set_campaign_field_subject('latest-test', 'custom', 'latest', true);
  for i in 1..25 loop
    current_paper := t.admit('latest-field-' || i, 'latest-publisher',
      '{"title":"Paged field paper","categories":[{"scheme":"custom","code":"latest"}]}'::jsonb);
    ids := array_append(ids, current_paper.id);
  end loop;
  perform sciscape_private.block('publication', ids[1], 'hide one fixture', 'test');
  select array_agg(id order by id desc) into expected_ids from unnest(ids[2:25]) id;

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('campaign', 'latest-test', 'asOf', as_of, 'sort', 'latest'));
  perform t.eq((select array_agg(r ->> 'id' order by ord)
                from jsonb_array_elements(rows) with ordinality as x(r, ord)),
    expected_ids[1:21], 'date-index path returns 20 visible papers plus lookahead in digest order');
  perform t.eq(rows #>> '{0,match_reasons,subjects,0,code}', 'latest', 'date-index path preserves subject match reasons');

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object(
    'campaign', 'latest-test', 'asOf', as_of, 'sort', 'latest',
    'after', jsonb_build_object('accepted_at', as_of, 'id', expected_ids[20], 'count', 0)
  ));
  perform t.eq((select array_agg(r ->> 'id' order by ord)
                from jsonb_array_elements(rows) with ordinality as x(r, ord)),
    expected_ids[21:24], 'fallback returns the rest of the page with the same visibility and cursor');
end
$$;
