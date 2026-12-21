-- Signed sciscape:campaign-update publications from a campaign's own signing key
-- surface on campaign_info without inflating paper counts, feeds, or subcampaign trees.
do $$
declare
  root t.pub := t.admit('cu-root', 'cu-owner', '{"title":"Root campaign","categories":[{"scheme":"sciscape","code":"campaign"}]}');
  target text := 'sci:sha256:' || root.id;
  stamp timestamptz := now();
  paper t.pub;
  upd1 t.pub;
  upd2 t.pub;
  foreign_upd t.pub;
  info jsonb;
  branch_papers jsonb;
  rows jsonb;
begin
  paper := t.admit('cu-paper', 'cu-researcher', jsonb_build_object(
    'title', 'Actual research paper',
    'categories', '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', target))
  ), p_target_keys => array[target]);
  perform t.backdate(paper.id, stamp - interval '3 hours');

  upd1 := t.admit('cu-upd-1', 'cu-owner', jsonb_build_object(
    'title', 'Tree rebuild 1',
    'abstract', 'First rebuild summary.',
    'categories', '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', target))
  ), p_target_keys => array[target]);
  perform t.backdate(upd1.id, stamp - interval '2 hours');

  upd2 := t.admit('cu-upd-2', 'cu-owner', jsonb_build_object(
    'title', 'Tree rebuild 2',
    'abstract', 'Second rebuild summary.',
    'categories', '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', target))
  ), p_target_keys => array[target]);
  perform t.backdate(upd2.id, stamp - interval '1 hour');

  -- A campaign-update signed by a different key must NOT appear on the campaign.
  foreign_upd := t.admit('cu-foreign', 'cu-stranger', jsonb_build_object(
    'title', 'Unauthorized update',
    'abstract', 'Should be ignored on campaign_info.',
    'categories', '[{"scheme":"sciscape","code":"campaign-update"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', target))
  ), p_target_keys => array[target]);
  perform t.backdate(foreign_upd.id, stamp - interval '30 minutes');

  info := sciscape_worker_v1.campaign_info(root.id);
  perform t.eq((info ->> 'canonical_citing_papers')::int, 1, 'campaign updates do not inflate citing_papers');
  perform t.eq(jsonb_array_length(info -> 'children'), 0, 'campaign updates do not become subcampaigns');
  perform t.eq((info ->> 'update_count')::int, 2, 'only updates from the campaign signing key are counted');
  perform t.eq(info #>> '{latest_update,id}', upd2.id, 'latest_update picks the newest same-key update');
  perform t.eq(info #>> '{latest_update,abstract}', 'Second rebuild summary.', 'latest_update includes abstract');
  perform t.assert(jsonb_typeof(info #> '{latest_update,descriptors}') = 'array', 'latest_update includes descriptors');
  perform t.eq(info #>> '{updates,0,id}', upd2.id, 'updates ordered newest first (0)');
  perform t.eq(info #>> '{updates,1,id}', upd1.id, 'updates ordered newest first (1)');

  -- Excluded from campaign branch papers and papers_only catalog search.
  branch_papers := sciscape_worker_v1.campaign_branch_papers(root.id, 20);
  perform t.eq(jsonb_array_length(branch_papers -> 'papers'), 1, 'branch papers exclude campaign updates');
  perform t.eq(branch_papers #>> '{papers,0,id}', paper.id, 'only the real paper is listed');

  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('papers_only', true, 'campaign', root.id, 'asOf', stamp));
  perform t.eq(jsonb_array_length(rows), 1, 'papers_only search excludes campaign updates');
  perform t.eq(rows #>> '{0,id}', paper.id, 'papers_only returns only the research paper');

  -- Explicit category search with papers_only=false still finds campaign updates.
  rows := sciscape_worker_v1.search_catalog(jsonb_build_object('scheme', 'sciscape', 'code', 'campaign-update', 'papers_only', false, 'asOf', stamp));
  perform t.assert(exists (select 1 from jsonb_array_elements(rows) r where r ->> 'id' = upd2.id),
    'explicit campaign-update category search finds updates');

  -- Blocking the latest update falls back to the previous valid update.
  perform sciscape_private.block('publication', upd2.id, 'hide latest update', 'test-mod');
  info := sciscape_worker_v1.campaign_info(root.id);
  perform t.eq((info ->> 'update_count')::int, 1, 'blocked update is excluded from update_count');
  perform t.eq(info #>> '{latest_update,id}', upd1.id, 'latest_update falls back to previous unblocked update');
end $$;
