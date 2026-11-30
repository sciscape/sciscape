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
