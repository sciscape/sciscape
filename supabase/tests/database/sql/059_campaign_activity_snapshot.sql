do $$
declare
  campaign t.pub := t.admit('snapshot-campaign', 'campaign-owner',
    '{"categories":[{"scheme":"sciscape","code":"campaign"},{"scheme":"arxiv","code":"astro-ph.EP"}]}');
  target text := 'sci:sha256:' || campaign.id;
  citation jsonb := jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target)));
  first_paper t.pub := t.admit('snapshot-first', 'first-key', citation, p_target_keys => array[target]);
  second_paper t.pub;
  past timestamptz;
begin
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'uninitialized activity is unavailable');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'first tick initializes the snapshot');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'initial paper count');
  perform t.assert(t.denied('anon', 'select sciscape_private.refresh_campaign_field_activity()'), 'public reads cannot refresh');
  perform t.assert(t.denied('service_role', 'select sciscape_private.compute_campaign_field_activity(now())'), 'API roles cannot run the aggregate');

  perform sciscape_private.record_revocation(t.revocation('unpublished-key'), t.sig('revoke-unpublished-key'));
  perform sciscape_private.record_revocation(t.revocation('first-key'), t.sig('revoke-paper-author'));
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'revocations unrelated to campaign ownership leave activity available');
  perform t.assert(not sciscape_private.refresh_campaign_field_activity(), 'an unrelated revocation respects the cadence');

  second_paper := t.admit('snapshot-second', 'second-key', citation, p_target_keys => array[target]);
  perform t.assert(not sciscape_private.refresh_campaign_field_activity(), 'admissions respect the cadence');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'a new paper leaves the previous count available');
  update sciscape_private.campaign_field_activity_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'the next due tick includes the admission');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '2', 'the count includes both papers');

  update sciscape_private.campaign_fields set name = 'Astronomy test field' where slug = 'astronomy';
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'a field edit withdraws the old label');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after the field edit');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,name}', 'Astronomy test field', 'refresh publishes the new label');

  perform sciscape_private.block('publication', second_paper.id, 'Hide a counted paper', 'test');
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'a paper block immediately withdraws counts');
  perform t.eq(sciscape_private.cache_versions() ->> 'campaign_activity_snapshot_available', 'false', 'cache metadata withdraws the sidebar');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'moderation bypasses the normal refresh interval');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'the blocked paper is omitted');

  perform sciscape_private.block('account', 'domain:hidden.example', 'Block an account before association', 'test');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after the account block');
  insert into sciscape_private.account_claims (key_x, account_type, account_id, claim, signature, expires_at)
  values (campaign.key_x, 'domain', 'hidden.example', t.claim('campaign-owner', 'domain', 'hidden.example'),
    t.sig('blocked-campaign-association'), now() + interval '1 day');
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'a retained blocked association withdraws the leader');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after the retained association');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) -> 'fields', '[]'::jsonb, 'the hidden leader is omitted');

  perform sciscape_private.clear_block('account', 'domain:hidden.example', 'Restore the campaign', 'test');
  perform t.backdate(first_paper.id, now() - interval '24 hours 2 minutes');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'clear backdating markers before checking clock-only expiry');
  past := now() - interval '6 minutes';
  update sciscape_private.campaign_field_activity_cache
     set fields = sciscape_private.compute_campaign_field_activity(past), updated_at = past;
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'the earlier window included the paper');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'a clean snapshot refreshes as the window moves');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) -> 'fields', '[]'::jsonb, 'the aging paper drops out without new writes');

  perform t.backdate(first_paper.id, now() - interval '1 hour');
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'an edited admission withdraws the old count');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after the admission edit');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,campaign_id}', campaign.id, 'the campaign leads before revocation');
  perform sciscape_private.record_revocation(t.revocation('campaign-owner'), t.sig('revoke-campaign-owner'));
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'campaign revocation withdraws the cached result');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after campaign revocation');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) -> 'fields', '[]'::jsonb, 'the revoked campaign is omitted');
  update sciscape_private.campaign_field_activity_cache set updated_at = now() - interval '11 minutes';
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'old results expire if refreshes stop');
  perform t.eq(sciscape_private.cache_versions() ->> 'campaign_activity_snapshot_available', 'false', 'expired HTML and sidebar keys are withdrawn');
end $$;

do $$
declare
  campaign t.pub := t.admit('sidebar-linked-campaign', 'sidebar-owner',
    '{"categories":[{"scheme":"sciscape","code":"campaign"},{"scheme":"arxiv","code":"astro-ph.EP"}]}');
  target text := 'sci:sha256:' || campaign.id;
  subjects jsonb := '{"categories":[{"scheme":"arxiv","code":"cs.LG"}]}'::jsonb;
  old_paper t.pub;
  activity jsonb;
begin
  perform t.admit('sidebar-ml-arxiv', 'sidebar-author', subjects);
  perform t.admit('sidebar-ml-anzsrc', 'sidebar-author', '{"categories":[{"scheme":"anzsrc-for-2020","code":"4611"}]}');
  old_paper := t.admit('sidebar-old', 'sidebar-author', subjects);
  perform t.backdate(old_paper.id, now() - interval '25 hours');
  perform t.admit('sidebar-nomination', 'sidebar-author',
    '{"categories":[{"scheme":"arxiv","code":"cs.LG"},{"scheme":"sciscape","code":"landscape-submission"}]}');
  perform t.admit('sidebar-linked-paper', 'sidebar-author',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target))), p_target_keys => array[target]);

  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refreshes subject-only fields');
  activity := sciscape_worker_v1.campaign_field_activity(5);
  perform t.eq(activity #> '{active_fields,0}',
    '{"slug":"machine-learning","name":"Machine Learning","papers":2,"campaign_id":null,"campaign_title":null}'::jsonb,
    'shows the most active field from subject matches alone, excluding old papers and nominations');
  perform t.eq(activity #>> '{active_fields,1,campaign_id}', campaign.id, 'keeps the campaign link in the next field');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(1) -> 'fields', jsonb_build_array(activity #> '{active_fields,1}'),
    'legacy clients keep linked entries even when an unlinked field ranks first');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.campaign_field_activity(1) -> 'active_fields'), 1, 'limits the expanded response');
end $$;
