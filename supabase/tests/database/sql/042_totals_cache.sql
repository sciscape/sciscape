-- Summary counts may lag; reads and unrelated writes must never trigger a scan.
do $$
declare
  target t.pub;
  source t.pub;
  snapshot_at timestamptz;
begin
  perform t.assert(not sciscape_private.refresh_catalog_totals(), 'clean snapshot skips refresh');
  target := t.admit('cached-target', 'k-cached-target');
  source := t.admit('cached-source', 'k-cached-source',
    '{"citations":[{"target":"doi:10.1/x"},{"target":"doi:10.1/x"}]}',
    p_domain => 'source.example', p_target_keys => array['doi:10.1/x', 'doi:10.1/x']);
  perform t.eq((select publications from sciscape_catalog_v1.totals), 0::bigint, 'admissions keep prior snapshot');
  perform t.eq((select count(*) from sciscape_private.catalog_snapshot_dirty), 3::bigint,
    'one transaction leaves only one marker for each snapshot');
  perform t.assert(not sciscape_private.refresh_catalog_totals(), 'dirty snapshot still obeys five-minute limit');
  perform t.assert(t.refresh_totals(), 'aged dirty snapshot refreshes');
  perform t.eq((select publications from sciscape_catalog_v1.totals), 2::bigint, 'refreshed publication count');
  perform t.eq((select citations from sciscape_catalog_v1.totals), 1::bigint, 'duplicate citation targets count once per source');
  select updated_at into snapshot_at from sciscape_private.catalog_totals_cache;

  -- Multiple readers, including the public API role, read without writes.
  perform * from sciscape_catalog_v1.totals;
  perform t.assert(not t.denied('anon', 'select * from sciscape_catalog_v1.totals'), 'anon can read snapshot');
  perform t.assert(t.denied('anon', 'select sciscape_private.refresh_catalog_totals()'), 'anon cannot refresh');
  perform t.assert(t.denied('service_role', 'select sciscape_private.refresh_catalog_totals()'), 'service role cannot refresh');
  perform t.eq((select updated_at from sciscape_catalog_v1.totals), snapshot_at, 'reads preserve snapshot time');
  perform t.add_claim('k-cached-source', 'domain', 'source.example');
  perform sciscape_private.record_timestamp_proof(sha256(target.signature), '\x3001', now(), 'FreeTSA', 'job');
  update sciscape_private.account_claims set checked_at = clock_timestamp(), expires_at = now() + interval '1 day';
  perform sciscape_private.record_revocation(t.revocation('k-cached-target'), t.sig('cached-revocation'));
  perform t.eq((select count(*) from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'), 0::bigint, 'proofs, checks and revocations do not invalidate');
  update sciscape_private.catalog_totals_cache set updated_at = now() - interval '1 hour';
  perform t.assert(not sciscape_private.refresh_catalog_totals(), 'old unchanged snapshot does not recompute');

  -- Moderation acts immediately on actual content; only summary counts lag.
  perform sciscape_private.block('publication', source.id, 'test', 'op');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = source.id), 0::bigint, 'block immediately hides publication');
  perform t.assert(sciscape_private.refresh_catalog_totals(), 'block marks old snapshot dirty');
  perform t.eq((select publications from sciscape_catalog_v1.totals), 1::bigint, 'refresh excludes blocked publication');
  perform t.eq((select citations from sciscape_catalog_v1.totals), 0::bigint, 'refresh excludes blocked source citations');
  perform sciscape_private.clear_block('publication', source.id, 'test', 'op');
  perform t.assert(not sciscape_private.refresh_catalog_totals(), 'clear cannot force a second refresh in five minutes');
  perform t.eq((select count(*) from sciscape_catalog_v1.publications where id = source.id), 1::bigint, 'clear immediately restores publication');
  perform t.refresh_totals();
  perform t.eq((select publications from sciscape_catalog_v1.totals), 2::bigint, 'refresh incorporates clear');

  -- Claim insertion can change visibility through an existing account block.
  perform sciscape_private.block('account', 'domain:blocked.example', 'test', 'op');
  perform t.refresh_totals();
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'publish the directory after the account block');
  perform t.assert(sciscape_worker_v1.catalog_contributors() @> '[{"account":{"id":"source.example"}}]', 'unassociated block leaves the original contributor visible');
  -- Simulate importing retained history (normal admission rejects new blocked claims).
  insert into sciscape_private.account_claims (key_x, account_type, account_id, claim, signature, expires_at)
  values (source.key_x, 'domain', 'blocked.example',
    t.claim('k-cached-source', 'domain', 'blocked.example'), t.sig('imported-claim'), now() + interval '1 day');
  perform t.assert(sciscape_worker_v1.catalog_contributors() is null, 'a retained association with a blocked account withdraws the directory');
  perform t.assert(sciscape_private.refresh_catalog_contributors(), 'refreshes after import of the blocked association');
  perform t.assert(not (sciscape_worker_v1.catalog_contributors() @> '[{"account":{"id":"source.example"}}]'), 'blocked signing key contributes no accounts');
  perform t.assert(exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'), 'new retained association invalidates totals');
  perform t.refresh_totals();
  perform t.eq((select publications from sciscape_catalog_v1.totals), 1::bigint, 'retained blocked association excluded');

  -- Invalidations are transactional, not a sequence that can race commit order.
  begin
    perform t.admit('rolled-back', 'k-rolled-back');
    raise exception using errcode = 'P0002', message = 'rollback test';
  exception when no_data_found then null;
  end;
  perform t.eq((select count(*) from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'), 0::bigint, 'rollback also rolls back invalidation');
end $$;

-- Exercise the function-level memory setting, including restoration to the
-- caller's budget. The test-only visibility hook runs inside the actual count.
create function t.require_refresh_memory() returns boolean language plpgsql volatile as $$
begin
  perform t.eq(current_setting('work_mem'), '64MB', 'refresh has its scoped memory budget');
  return true;
end $$;
create or replace view sciscape_private.visible_catalog as
select id, key_x, accepted_at from sciscape_private.visible_publications
where accepted_at is not null and t.require_refresh_memory();
set work_mem = '1MB';
insert into sciscape_private.catalog_snapshot_dirty values ('catalog', pg_current_xact_id());
select t.assert(t.refresh_totals(), 'refresh executes with the scoped memory budget');
select t.eq(current_setting('work_mem'), '1MB', 'refresh restores caller memory setting');
