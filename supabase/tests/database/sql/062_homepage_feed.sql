do $$
declare
  first t.pub := t.admit('homepage-first', 'homepage-owner');
  later t.pub;
  snapshot_at timestamptz;
  visible_rows jsonb;
begin
  perform t.assert(not (sciscape_worker_v1.cache_versions(true) ->> 'homepage_feed_snapshot_available')::boolean,
    'a migration starts with no snapshot');
  perform t.assert(t.denied('anon', 'select sciscape_private.refresh_homepage_feed()'), 'public requests cannot build the snapshot');
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'refresh initializes the latest feed');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;
  perform t.eq(sciscape_worker_v1.homepage_feed(snapshot_at) #>> '{0,id}', first.id, 'initial card is present');

  later := t.admit('homepage-later', 'homepage-other-owner');
  perform t.assert(not sciscape_private.refresh_homepage_feed(), 'refreshes are spaced five minutes apart');
  perform t.eq(jsonb_array_length(sciscape_worker_v1.homepage_feed(snapshot_at)), 1, 'new submissions leave the previous page available');

  perform sciscape_private.block('publication', first.id, 'Homepage visibility case', 'test');
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is null, 'blocking a paper immediately withdraws the snapshot');
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'a visibility marker makes the next tick due');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;
  visible_rows := sciscape_worker_v1.homepage_feed(snapshot_at);
  perform t.eq(jsonb_array_length(visible_rows), 1, 'refreshed page excludes the blocked card');
  perform t.eq(visible_rows #>> '{0,id}', later.id, 'new public card is shown after refresh');

  perform sciscape_private.block('source_host', 'archive.example', 'Homepage source visibility case', 'test');
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is null, 'source blocks also withdraw cached cards');
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'refresh after the source host block');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;
  perform t.eq(sciscape_worker_v1.homepage_feed(snapshot_at) #> '{0,descriptors}', '[]'::jsonb, 'blocked locations are absent from the card');
end $$;

do $$
declare
  old_paper t.pub;
  newest t.pub;
  snapshot_at timestamptz;
begin
  perform sciscape_private.clear_block('source_host', 'archive.example', 'Prepare homepage range fixture', 'test');
  old_paper := t.admit('homepage-off-page', 'homepage-off-page-owner');
  perform t.backdate(old_paper.id, now() - interval '7 days');
  for n in 1..21 loop
    newest := t.admit('homepage-window-' || n, 'homepage-current-owner');
  end loop;
  update sciscape_private.homepage_feed_cache set updated_at = now() - interval '6 minutes';
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'refresh a full homepage feed');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;
  perform t.eq(jsonb_array_length(sciscape_worker_v1.homepage_feed(snapshot_at)), 21, 'homepage has a full candidate window');

  perform sciscape_private.record_account_check_failure(old_paper.key_x, 'domain', 'lab.example');
  perform sciscape_private.record_revocation(t.revocation('homepage-off-page-owner'), t.sig('homepage-off-page-revoke'));
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is not null, 'older publisher changes leave the homepage available');
  perform t.assert(not sciscape_private.refresh_homepage_feed(), 'older publisher changes respect the refresh cadence');

  -- A refresh that did not see the change can publish a different set of keys.
  -- The pending marker must guard that new generation as well.
  update sciscape_private.homepage_feed_cache
     set publisher_keys = array_append(publisher_keys, old_paper.key_x);
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is null, 'a marker guards a new generation containing the changed publisher');
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'refresh clears the older publisher marker');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;

  perform sciscape_private.record_account_check_failure(newest.key_x, 'domain', 'lab.example');
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is null, 'a current card byline change immediately withdraws the snapshot');
  perform t.assert(sciscape_private.refresh_homepage_feed(), 'refresh the current byline');
  select updated_at into strict snapshot_at from sciscape_private.homepage_feed_cache;
  perform sciscape_private.record_revocation(t.revocation('homepage-current-owner'), t.sig('homepage-current-revoke'));
  perform t.assert(sciscape_worker_v1.homepage_feed(snapshot_at) is null, 'current publisher revocation immediately withdraws the snapshot');
end $$;
