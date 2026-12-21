-- Campaign membership: papers a charter cites (included) beside papers that
-- cite it (contributed), relation filtering, visibility, paging, and previews.
-- Content digests mean a charter can only include papers published before it.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  workflow jsonb := '[{"scheme":"sciscape","code":"workflow"}]';
  background_a t.pub;
  background_b t.pub;
  older_result t.pub;
  method t.pub;
  parent t.pub;
  root t.pub;
  child t.pub;
  child_background t.pub;
  contribution t.pub;
  root_key text;
  info jsonb;
  page jsonb;
  groups jsonb;
  ids text[];
  paged text[] := '{}';
  cursor_at timestamptz;
  cursor_id text;
begin
  background_a := t.admit('member-background-a', 'member-author-a',
    '{"title":"Earlier survey A","abstract":"First background paper. It has a second sentence."}'::jsonb);
  background_b := t.admit('member-background-b', 'member-author-b',
    '{"title":"Earlier survey B","abstract":"Second background paper."}'::jsonb);
  older_result := t.admit('member-older-result', 'member-author-c',
    '{"title":"A result the campaign replaces"}'::jsonb);
  method := t.admit('member-workflow', 'member-author-d',
    jsonb_build_object('title', 'Shared workflow', 'categories', workflow));
  parent := t.admit('member-parent', 'member-owner',
    jsonb_build_object('title', 'Campaign: Parent question', 'categories', marker));

  -- The charter lists B before A, supersedes one result, and cites a workflow and its parent.
  root := t.admit('member-root', 'member-owner',
    jsonb_build_object('title', 'Campaign: Members', 'categories', marker,
      'citations', jsonb_build_array(
        jsonb_build_object('target', 'sci:sha256:' || background_b.id, 'relations', '["uses"]'::jsonb),
        jsonb_build_object('target', 'sci:sha256:' || background_a.id),
        jsonb_build_object('target', 'sci:sha256:' || older_result.id, 'relations', '["supersedes"]'::jsonb),
        jsonb_build_object('target', 'sci:sha256:' || method.id),
        jsonb_build_object('target', 'sci:sha256:' || parent.id))),
    p_target_keys => array['sci:sha256:' || background_b.id, 'sci:sha256:' || background_a.id,
                           'sci:sha256:' || older_result.id, 'sci:sha256:' || method.id, 'sci:sha256:' || parent.id]);
  root_key := 'sci:sha256:' || root.id;

  child_background := t.admit('member-child-background', 'member-author-e',
    '{"title":"Background for the subquestion"}'::jsonb);
  child := t.admit('member-child', 'member-owner',
    jsonb_build_object('title', 'Campaign: Subquestion', 'categories', marker,
      'citations', jsonb_build_array(
        jsonb_build_object('target', root_key),
        jsonb_build_object('target', 'sci:sha256:' || child_background.id))),
    p_target_keys => array[root_key, 'sci:sha256:' || child_background.id]);
  contribution := t.admit('member-contribution', 'member-author-f',
    jsonb_build_object('title', 'New result', 'citations', jsonb_build_array(jsonb_build_object('target', root_key))),
    p_target_keys => array[root_key]);
  perform t.backdate(background_a.id, now() - interval '6 days');
  perform t.backdate(background_b.id, now() - interval '5 days');
  perform t.backdate(child_background.id, now() - interval '4 days');
  perform t.backdate(contribution.id, now() - interval '2 days');

  perform t.eq((select array_agg(paper_id order by position) from sciscape_private.campaign_cited_papers where charter_id = root.id),
    array[background_b.id, background_a.id], 'charters include cited papers in sci.json order without workflows, campaigns, or superseded results');

  info := sciscape_worker_v1.campaign_member_papers(root.id, 51);
  select array_agg(r ->> 'id' order by n) into ids from jsonb_array_elements(info -> 'papers') with ordinality x(r, n);
  perform t.eq(ids, array[contribution.id, child_background.id, background_b.id, background_a.id],
    'the member feed merges included and contributed papers newest first, including subcampaign members');
  perform t.assert(not (ids @> array[older_result.id] or ids @> array[method.id] or ids @> array[parent.id] or ids @> array[child.id]),
    'superseded results, workflows, and campaigns are not members');
  perform t.eq(info #> '{papers,0,contributes_to}', jsonb_build_array(root.id), 'a citing paper is contributed');
  perform t.eq(info #> '{papers,0,included_by}', '[]'::jsonb, 'a citing paper is not included');
  perform t.eq(info #> '{papers,1,included_by}', jsonb_build_array(child.id), 'a subcampaign charter includes its own papers');
  perform t.eq(info #> '{papers,2,included_by}', jsonb_build_array(root.id), 'the campaign includes the papers it cites');
  perform t.eq(info #> '{papers,2,contributes_to}', '[]'::jsonb, 'an included paper does not cite the campaign');
  perform t.eq(sciscape_worker_v1.campaign_branch_papers(root.id, 51) -> 'papers',
    jsonb_build_array((info #> '{papers,0}') - 'included_by' - 'contributes_to'),
    'campaign_branch_papers still lists only citing papers');

  -- One-paper pages walk the same order without gaps or repeats.
  loop
    page := sciscape_worker_v1.campaign_member_papers(root.id, 1, cursor_at, cursor_id);
    exit when jsonb_array_length(page -> 'papers') = 0;
    paged := paged || (page #>> '{papers,0,id}');
    cursor_at := (page #>> '{papers,0,accepted_at}')::timestamptz;
    cursor_id := page #>> '{papers,0,id}';
  end loop;
  perform t.eq(paged, ids, 'keyset pages cover the member feed exactly once');

  info := sciscape_worker_v1.campaign_member_previews(root.id);
  perform t.eq(info -> 'counts', '{"included":3,"contributed":1,"total":4}'::jsonb,
    'branch counts include subcampaign members');
  groups := info -> 'groups';
  perform t.eq(groups #>> '{0,campaign_id}', root.id, 'the campaign group comes first');
  perform t.eq((select array_agg(c ->> 'id' order by n) from jsonb_array_elements(groups #> '{0,papers}') with ordinality x(c, n)),
    array[background_b.id, background_a.id, contribution.id],
    'included previews follow sci.json order, then contributions newest first');
  perform t.eq(groups #>> '{0,papers,0,membership}', 'included', 'preview cards carry their membership');
  perform t.eq(groups #>> '{0,papers,0,abstract}', 'Second background paper.', 'preview cards carry the abstract');
  perform t.eq((groups #>> '{0,total}')::bigint, 3::bigint, 'the campaign group counts distinct direct members');
  perform t.eq(groups #>> '{1,campaign_id}', child.id, 'immediate subcampaigns have groups');
  perform t.eq(groups #>> '{1,papers,0,id}', child_background.id, 'a subcampaign group lists its own included paper');
  perform t.eq(sciscape_worker_v1.campaign_member_previews(child.id) -> 'counts',
    '{"included":1,"contributed":0,"total":1}'::jsonb, 'a subcampaign counts only its branch');

  -- Moderation hides an included paper everywhere.
  perform sciscape_private.block('publication', background_b.id, 'hide included fixture', 'test');
  perform t.assert(not (sciscape_worker_v1.campaign_member_papers(root.id, 51) -> 'papers'
    @> jsonb_build_array(jsonb_build_object('id', background_b.id))), 'a blocked included paper leaves the feed');
  perform t.eq((sciscape_worker_v1.campaign_member_previews(root.id) #>> '{counts,included}')::bigint, 2::bigint,
    'a blocked included paper leaves the counts');
  perform sciscape_private.clear_block('publication', background_b.id, 'restore fixture', 'test');

  perform t.eq(sciscape_worker_v1.campaign_member_papers(background_a.id, 51), null::jsonb, 'a paper is not a campaign');
  perform t.eq(sciscape_worker_v1.campaign_member_previews(background_a.id), null::jsonb, 'a paper has no previews');
  perform t.assert(t.denied('anon', 'select * from sciscape_private.campaign_cited_papers'), 'the membership view is private');
end $$;
