do $$
declare
  paper t.pub;
  charter t.pub;
  cited text;
  before_revision bigint;
begin
  perform t.assert(not sciscape_private.refresh_campaign_field_totals(), 'clean field snapshot skips refresh');
  perform t.assert(t.denied('anon', 'select sciscape_private.refresh_campaign_field_totals()'), 'anon cannot refresh field totals');
  perform t.assert(t.denied('anon', 'select paper_counts from sciscape_private.campaign_field_totals_cache'), 'field snapshot is private');

  paper := t.admit('new-neuroscience-paper', 'neuro-author', '{
    "title":"Neuroscience paper",
    "categories":[{"scheme":"arxiv","code":"q-bio.NC"}]
  }'::jsonb);
  perform t.assert(not sciscape_private.refresh_campaign_field_totals(), 'admission obeys the refresh cadence');
  perform t.eq((select f ->> 'paper_count' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) f
                where f ->> 'slug' = 'neuroscience'), '0', 'directory serves the previous complete snapshot');

  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'admission invalidates through the catalog revision');
  perform t.eq((select f ->> 'paper_count' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) f
                where f ->> 'slug' = 'neuroscience'), '1', 'directory serves the refreshed total');

  perform sciscape_private.block('publication', paper.id, 'hide fixture paper', 'test');
  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'moderation invalidates through the catalog revision');
  perform t.eq((select f ->> 'paper_count' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) f
                where f ->> 'slug' = 'neuroscience'), '0', 'hidden papers no longer count after refresh');

  charter := t.admit('physics-field-charter', 'charter-author',
    '{"title":"Campaign: Physics","categories":[{"scheme":"sciscape","code":"campaign"}]}'::jsonb);
  cited := 'sci:sha256:' || charter.id;
  perform t.admit('paper-citing-a-physics-charter', 'contributor',
    jsonb_build_object('title', 'Contribution', 'citations', jsonb_build_array(jsonb_build_object('target', cited))),
    p_target_keys => array[cited]);
  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'refresh after admission');
  perform sciscape_private.set_campaign_decision('field_placement', 'approve', charter.id, 'physics', 'fixture placement', 'test');
  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'editorial placement invalidates the field revision');
  perform t.eq((select f ->> 'paper_count' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) f
                where f ->> 'slug' = 'physics'), '1', 'new editorial placement adds its papers to the field');

  select revision into before_revision from sciscape_private.campaign_field_totals_cache;
  perform sciscape_private.record_revocation(t.revocation('charter-author'), t.sig('charter-revocation'));
  perform t.assert((select revision > before_revision from sciscape_private.campaign_field_totals_cache),
    'a signer revocation invalidates the field snapshot');
  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'refresh after revocation');
  perform t.eq((select f ->> 'paper_count' from jsonb_array_elements(sciscape_worker_v1.campaign_fields()) f
                where f ->> 'slug' = 'physics'), '0', 'revoked charters no longer contribute papers to the field');

  perform sciscape_private.set_campaign_field_subject('physics', 'arxiv', 'physics.optics', false);
  update sciscape_private.campaign_field_totals_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_totals(), 'editorial subject table changes also invalidate the snapshot');
end
$$;
