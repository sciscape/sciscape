-- A batch of campaign/workflow/submission records must not crowd out research or create
-- short pages. Keep signed records discoverable through the catalog/API.
do $$
declare
  root t.pub := t.admit('feed-root', 'feed-author', '{"categories":[{"scheme":"sciscape","code":"campaign"}]}');
  target text := 'sci:sha256:' || root.id;
  pub t.pub;
  stamp timestamptz := now();
  categories jsonb;
  rows jsonb;
  next_page jsonb;
  saved jsonb;
  query jsonb;
  expected text[] := '{}';
  actual text[];
  paper_ids text[] := '{}';
  first_campaign text;
  first_submission text;
begin
  for i in 1..25 loop
    pub := t.admit('feed-paper-' || i, 'feed-author', jsonb_build_object(
      'title', 'Calibration campaign workflow research ' || i,
      'categories', '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb,
      'citations', jsonb_build_array(jsonb_build_object('target', target))), p_target_keys => array[target]);
    perform t.backdate(pub.id, stamp - interval '1 day' - i * interval '1 second');
    paper_ids := array_append(paper_ids, pub.id);
    if i > 20 then expected := array_append(expected, pub.id); end if;
  end loop;
  for i in 1..33 loop
    categories := case i % 5
      when 0 then '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
      when 1 then '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb
      when 2 then '[{"scheme":"sciscape","code":"workflow"}]'::jsonb
      when 3 then '[{"scheme":"sciscape","code":"prompt"}]'::jsonb
      else '[{"scheme":"sciscape","code":"landscape-submission"}]'::jsonb end;
    pub := t.admit('feed-metadata-' || i, 'feed-author', jsonb_build_object(
      'title', 'Calibration metadata ' || i,
      'categories', categories || '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb,
      'citations', jsonb_build_array(jsonb_build_object('target', target))), p_target_keys => array[target]);
    perform t.backdate(pub.id, stamp - i * interval '1 second');
    if i = 5 then first_campaign := pub.id; end if;
    if i = 4 then first_submission := pub.id; end if;
  end loop;

  foreach query in array array[
    '{"papers_only":true}'::jsonb,
    '{"papers_only":true,"publisher":"lab.example"}'::jsonb,
    '{"papers_only":true,"account":"domain:lab.example"}'::jsonb,
    '{"papers_only":true,"sort":"cited"}'::jsonb,
    '{"papers_only":true,"sort":"rated"}'::jsonb,
    '{"papers_only":true,"q":"calibration","sort":"relevance"}'::jsonb,
    '{"papers_only":true,"scheme":"arxiv","code":"q-bio.NC"}'::jsonb,
    '{"papers_only":true,"campaign":"neuroscience"}'::jsonb,
    '{"papers_only":true,"campaign":"neuroscience","q":"calibration"}'::jsonb,
    jsonb_build_object('papers_only',true,'campaign',root.id)
  ] loop
    rows := sciscape_worker_v1.search_catalog(query || jsonb_build_object('asOf',stamp));
    perform t.eq(jsonb_array_length(rows), 21, 'paper page fills before limit, including scope fast path: ' || query::text);
    perform t.assert(not exists (select 1 from jsonb_array_elements(rows) r where not (r->>'id' = any(paper_ids))),
      'only research appears across filters and sorts: ' || query::text);
  end loop;

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('papers_only',true,'sort','latest','asOf',stamp));
  saved := rows -> 19;
  next_page := sciscape_worker_v1.search_catalog(jsonb_build_object('papers_only',true,'sort','latest','asOf',stamp,
    'after',jsonb_build_object('id',saved->>'id','accepted_at',saved->>'accepted_at')));
  select array_agg(r->>'id' order by n) into actual from jsonb_array_elements(next_page) with ordinality as result(r,n);
  perform t.eq(actual, expected, 'next page contains every remaining paper exactly once');

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('asOf',stamp));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where not (r->>'id' = any(paper_ids))),
    'API callers without papers_only retain metadata records');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('scheme','sciscape','code','campaign','papers_only',false,'asOf',stamp));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r->>'id'=first_campaign), 'explicit campaign discovery remains available');
  perform t.assert(exists (select 1 from sciscape_catalog_v1.publications where id=first_campaign), 'campaign remains a citable catalog publication');
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('scheme','sciscape','code','landscape-submission','papers_only',false,'asOf',stamp));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r->>'id'=first_submission),
    'explicit Landscape submission discovery remains available');
  perform t.assert(exists (select 1 from sciscape_worker_v1.campaign_catalog('branches',48,array[target]) r where r->>'id'=first_campaign),
    'campaign tree still contains the excluded charter');
  perform t.assert(exists (select 1 from sciscape_catalog_v1.citations c where c.source_id=first_campaign and c.target='sci:sha256:' || root.id),
    'campaign citations are preserved');
end $$;
