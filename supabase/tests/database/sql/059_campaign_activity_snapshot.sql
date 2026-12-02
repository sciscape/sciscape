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

  second_paper := t.admit('snapshot-second', 'second-key', citation, p_target_keys => array[target]);
  perform t.assert(not sciscape_private.refresh_campaign_field_activity(), 'admissions respect the cadence');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '1', 'a new paper leaves the previous count available');
  update sciscape_private.campaign_field_activity_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'the next due tick includes the admission');
  perform t.eq(sciscape_worker_v1.campaign_field_activity(5) #>> '{fields,0,papers}', '2', 'the count includes both papers');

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

  perform sciscape_private.record_revocation(t.revocation('campaign-owner'), t.sig('revoke-campaign-owner'));
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'campaign revocation withdraws the cached result');
  perform t.assert(sciscape_private.refresh_campaign_field_activity(), 'refresh after campaign revocation');
  update sciscape_private.campaign_field_activity_cache set updated_at = now() - interval '11 minutes';
  perform t.assert(sciscape_worker_v1.campaign_field_activity(5) is null, 'old results expire if refreshes stop');
  perform t.eq(sciscape_private.cache_versions() ->> 'campaign_activity_snapshot_available', 'false', 'expired HTML and sidebar keys are withdrawn');
end $$;
