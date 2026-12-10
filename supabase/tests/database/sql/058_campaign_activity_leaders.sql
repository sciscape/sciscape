do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  gaia t.pub := t.admit('gaia-leader', 'gaia-owner', jsonb_build_object(
    'title', 'Gaia candidates', 'categories', marker || '[{"scheme":"arxiv","code":"astro-ph.EP"},
      {"scheme":"arxiv","code":"physics.ao-ph"}]'::jsonb));
  bird t.pub := t.admit('bird-leader', 'bird-owner', jsonb_build_object(
    'title', 'Bird migration', 'categories', marker || '[{"scheme":"arxiv","code":"q-bio.PE"}]'::jsonb));
  brain t.pub := t.admit('brain-leader', 'brain-owner', jsonb_build_object(
    'title', 'Brain activity', 'categories', marker || '[{"scheme":"arxiv","code":"q-bio.NC"}]'::jsonb));
  campaign record;
  target text;
  fields jsonb;
begin
  for campaign in select * from (values (brain.id, 4), (gaia.id, 3), (bird.id, 1)) as v (id, paper_count) loop
    target := 'sci:sha256:' || campaign.id;
    for n in 1..campaign.paper_count loop
      perform t.admit('citing-' || campaign.id || '-' || n, 'author-' || campaign.id,
        jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target))),
        p_target_keys => array[target]);
    end loop;
  end loop;

  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'initialize activity');
  fields := sciscape_worker_v1.campaign_field_activity() -> 'fields';
  perform t.eq(jsonb_array_length(fields), 3, 'a repeated leader does not consume a top-three slot');
  perform t.eq(fields #>> '{0,campaign_id}', brain.id, 'the most active field leads the sidebar');
  perform t.eq(fields #>> '{1,campaign_id}', gaia.id, 'the cross-listed campaign appears once');
  perform t.eq(fields #>> '{1,slug}', 'astronomy', 'display order breaks a tie between equally active fields');
  perform t.eq(fields #>> '{1,papers}', '3', 'the visible field keeps its distinct paper count');
  perform t.eq(fields #>> '{2,campaign_id}', bird.id, 'the next distinct leader fills the last slot');
  perform t.eq(fields #>> '{2,slug}', 'biology', 'the bird migration campaign appears under Biology');
end $$;

-- The current Worker requests five entries; the compatibility call still returns three.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  campaign t.pub;
  field text;
  fields jsonb;
begin
  foreach field in array array['physics', 'history', 'mathematics'] loop
    campaign := t.admit('independent-leader-' || field, 'leader-owner-' || field,
      jsonb_build_object('title', field || ' question', 'categories', marker));
    perform sciscape_private.set_campaign_decision('field_placement', 'approve',
      campaign.id, field, 'Independent activity leader', 'test');
    for n in 1..2 loop
      perform t.admit('independent-paper-' || field || '-' || n, 'paper-owner-' || field,
        jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', 'sci:sha256:' || campaign.id))),
        p_target_keys => array['sci:sha256:' || campaign.id]);
    end loop;
  end loop;

  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh activity after editorial placement');
  fields := sciscape_worker_v1.campaign_field_activity(5) -> 'fields';
  perform t.eq(jsonb_array_length(fields), 5, 'five distinct leaders fill the current sidebar');
  perform t.eq((select count(distinct value ->> 'campaign_id')::integer from jsonb_array_elements(fields)),
    5, 'all five campaign slots are unique');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(6) -> 'fields', fields,
    'requesting more than five still caps the unique leaders at five');
  perform t.eq(sciscape_worker_v1.campaign_field_activity() -> 'fields',
    jsonb_build_array(fields -> 0, fields -> 1, fields -> 2), 'the compatibility call returns the first three leaders');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(0) -> 'fields', '[]'::jsonb,
    'a zero limit returns no leaders');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(-1) -> 'fields', '[]'::jsonb,
    'a negative limit returns no leaders');
end $$;

-- Count each subject or citation match once, and rank campaigns by citations.
do $$
declare
  marker jsonb := '[{"scheme":"sciscape","code":"campaign"}]';
  linguistic_subject jsonb := '[{"scheme":"anzsrc-for-2020","code":"470409"}]';
  root t.pub := t.admit('untagged-linguistics-root', 'linguistics-owner', jsonb_build_object('categories', marker));
  root_target text := 'sci:sha256:' || root.id;
  child t.pub := t.admit('linguistics-child', 'child-owner', jsonb_build_object(
    'categories', marker, 'citations', jsonb_build_array(jsonb_build_object('target', root_target))),
    p_target_keys => array[root_target]);
  child_target text := 'sci:sha256:' || child.id;
  tagged t.pub := t.admit('tagged-linguistics-root', 'tagged-owner',
    jsonb_build_object('categories', marker || linguistic_subject));
  tagged_target text := 'sci:sha256:' || tagged.id;
  paper t.pub;
  fields jsonb;
begin
  perform sciscape_private.set_campaign_decision('field_placement', 'approve',
    root.id, 'linguistics', 'Place the untagged root', 'test');
  perform t.admit('field-citation-only', 'paper-owner', jsonb_build_object(
    'citations', jsonb_build_array(jsonb_build_object('target', child_target))),
    p_target_keys => array[child_target]);
  perform t.admit('field-citation-and-subject', 'paper-owner', jsonb_build_object(
    'categories', linguistic_subject, 'citations', jsonb_build_array(
      jsonb_build_object('target', root_target), jsonb_build_object('target', tagged_target))),
    p_target_keys => array[root_target, tagged_target]);
  perform t.admit('field-subject-only', 'paper-owner', jsonb_build_object('categories', linguistic_subject));
  perform t.admit('field-subject-group', 'paper-owner',
    '{"categories":[{"scheme":"anzsrc-for-2020","code":"4704"}]}');
  perform t.admit('field-subject-corpus', 'paper-owner',
    '{"categories":[{"scheme":"anzsrc-for-2020","code":"470404"}]}');

  perform t.admit('field-workflow', 'paper-owner', jsonb_build_object(
    'categories', linguistic_subject || '[{"scheme":"sciscape","code":"workflow"}]'::jsonb));
  perform t.admit('field-prompt', 'paper-owner', jsonb_build_object(
    'categories', linguistic_subject || '[{"scheme":"sciscape","code":"prompt"}]'::jsonb,
    'citations', jsonb_build_array(jsonb_build_object('target', tagged_target))),
    p_target_keys => array[tagged_target]);
  paper := t.admit('field-old', 'paper-owner', jsonb_build_object('categories', linguistic_subject));
  perform t.backdate(paper.id, now() - interval '24 hours 1 second');
  paper := t.admit('field-future', 'paper-owner', jsonb_build_object('categories', linguistic_subject));
  perform t.backdate(paper.id, now() + interval '1 second');
  paper := t.admit('field-blocked', 'paper-owner', jsonb_build_object('categories', linguistic_subject));
  perform sciscape_private.block('publication', paper.id, 'Exclude blocked subject matches', 'test');
  for n in 1..6 loop
    perform t.admit('chemistry-without-campaign-' || n, 'paper-owner',
      '{"categories":[{"scheme":"anzsrc-for-2020","code":"3401"}]}');
  end loop;

  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh activity for the newest fixture');
  fields := sciscape_worker_v1.campaign_field_activity(5) -> 'fields';
  perform t.eq(fields #>> '{0,slug}', 'linguistics', 'fields with active campaigns rank by the full 24-hour paper count');
  perform t.assert(not fields @> '[{"slug":"chemistry"}]'::jsonb,
    'subject-only fields without recent campaign contributions do not occupy a sidebar slot');
  perform t.eq(fields #>> '{0,papers}', '5', 'the field count includes subject and citation matches and deduplicates overlaps');
  perform t.eq(fields #>> '{0,campaign_id}', root.id, 'the main campaign leads by branch citations');
  perform t.eq((select count(*) from jsonb_array_elements(sciscape_private.search_catalog_scoped(
    jsonb_build_object('campaign', 'linguistics', 'since', now() - interval '24 hours', 'papers_only', true)))),
    5::bigint, 'the field count matches the past-day homepage field search');
end $$;
