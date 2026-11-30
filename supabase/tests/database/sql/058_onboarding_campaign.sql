do $$
declare
  charter t.pub;
  alternate t.pub;
  paper t.pub;
  actual jsonb;
begin
  charter := t.admit('onboarding-charter', 'onboarding-publisher',
    '{"title":"How high do waves get?","abstract":"Measure wave height.","categories":[{"scheme":"sciscape","code":"campaign"}]}'::jsonb);
  alternate := t.admit('onboarding-legacy', 'onboarding-publisher',
    '{"title":"Earlier wave question","categories":[{"scheme":"sci-campaign","code":"charter"}]}'::jsonb);
  paper := t.admit('onboarding-paper', 'onboarding-publisher');

  perform t.assert(sciscape_worker_v1.campaign_recommendation() is null, 'unavailable default is omitted');

  update sciscape_private.settings set value = jsonb_build_object('id', charter.id) where key = 'onboarding_campaign';
  actual := sciscape_worker_v1.campaign_recommendation();
  perform t.eq(actual ->> 'id', charter.id, 'returns the configured public campaign');
  perform t.eq(actual ->> 'title', 'How high do waves get?', 'reads the title from the campaign');
  perform t.eq(actual ->> 'abstract', 'Measure wave height.', 'reads the abstract from the campaign');

  update sciscape_private.settings set value = jsonb_build_object('id', alternate.id) where key = 'onboarding_campaign';
  perform t.eq(sciscape_worker_v1.campaign_recommendation() ->> 'id', alternate.id, 'picks up recommendation changes');
  perform sciscape_private.set_campaign_decision('superseded_by', 'approve', alternate.id, charter.id, 'new charter', 'test');
  perform t.assert(sciscape_worker_v1.campaign_recommendation() is null, 'omits superseded campaigns');
  perform sciscape_private.set_campaign_decision('superseded_by', 'clear', alternate.id, charter.id, 'undo', 'test');
  perform sciscape_private.set_campaign_decision('same_question_as', 'approve', alternate.id, charter.id, 'same question', 'test');
  perform t.eq(sciscape_worker_v1.campaign_recommendation() ->> 'id', charter.id, 'resolves equivalent charters to the canonical campaign');

  update sciscape_private.settings set value = jsonb_build_object('id', charter.id) where key = 'onboarding_campaign';
  perform sciscape_private.block('publication', charter.id, 'hide fixture', 'test');
  perform t.assert(sciscape_worker_v1.campaign_recommendation() is null, 'omits hidden campaigns');

  update sciscape_private.settings set value = jsonb_build_object('id', paper.id) where key = 'onboarding_campaign';
  perform t.assert(sciscape_worker_v1.campaign_recommendation() is null, 'omits ordinary papers');

  update sciscape_private.settings set value = '{}'::jsonb where key = 'onboarding_campaign';
  perform t.assert(sciscape_worker_v1.campaign_recommendation() is null, 'supports clearing the recommendation');
end
$$;
