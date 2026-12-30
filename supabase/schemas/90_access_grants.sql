-- Access, part 2: privileges and row-level security.
--
-- Roles:
--   anon, authenticated  public read: SELECT on sciscape_catalog_v1 views and
--                        EXECUTE on sciscape_worker_v1 functions (via PostgREST).
--   service_role         edge functions: EXECUTE on the sciscape_private
--                        contract functions only; no direct table access.
--   sciscape_operator    moderation: block/clear/review functions and SELECT
--                        on private tables (RLS policies below).
--
-- Every migration that creates objects in these schemas must end with the
-- matching revoke/grant statements; supabase/tests/database checks this.

-- Start from nothing, whatever defaults the platform applied.
revoke all on schema sciscape_private, sciscape_catalog_v1, sciscape_worker_v1 from public, anon, authenticated, service_role;
revoke all on all tables in schema sciscape_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema sciscape_private from public, anon, authenticated, service_role;
revoke all on all functions in schema sciscape_private from public, anon, authenticated, service_role;
revoke all on all tables in schema sciscape_catalog_v1 from public, anon, authenticated, service_role;
revoke all on all functions in schema sciscape_worker_v1 from public, anon, authenticated, service_role;

alter default privileges in schema sciscape_private revoke all on tables from public;
alter default privileges in schema sciscape_private revoke all on functions from public;
alter default privileges in schema sciscape_private revoke all on sequences from public;
alter default privileges in schema sciscape_catalog_v1 revoke all on functions from public;
alter default privileges in schema sciscape_worker_v1 revoke all on functions from public;

-- Public catalog (read-only).
grant usage on schema sciscape_catalog_v1 to anon, authenticated, service_role;
grant select on all tables in schema sciscape_catalog_v1 to anon, authenticated, service_role;
-- Internal security barrier under sciscape_catalog_v1.publications (70_catalog.sql).
revoke all on sciscape_catalog_v1.catalog_entries from anon, authenticated, service_role;

-- Worker lookup API.
grant usage on schema sciscape_worker_v1 to anon, authenticated, service_role;
grant execute on all functions in schema sciscape_worker_v1 to anon, authenticated, service_role;

-- Edge function contract (service_role).
grant usage on schema sciscape_private to service_role, sciscape_operator;
grant execute on function
  sciscape_private.setting(text),
  sciscape_private.search_index_batch(text),
  sciscape_private.search_index_batch(text, boolean),
  sciscape_private.ack_search_index_batch(jsonb),
  sciscape_private.search_index_policy_version(),
  sciscape_private.search_index_moderation(),
  sciscape_private.search_index_graph(),
  sciscape_private.acquire_verification_lock(text, integer),
  sciscape_private.renew_verification_lock(text, uuid, integer),
  sciscape_private.record_verification_location_check(uuid, text, text, text, text, timestamptz),
  sciscape_private.release_verification_lock(text, uuid),
  sciscape_private.check_request_blocks(text, inet, text[], jsonb, text),
  sciscape_private.record_submission(uuid, text, bytea, bytea, bytea, text, jsonb, bigint[], bigint[], text[], inet, jsonb),
  sciscape_private.location_check_reusable(text, text),
  sciscape_private.reusable_locations(text, text[]),
  sciscape_private.record_location_check(text, text, text, text, timestamptz),
  sciscape_private.record_account_claim(bytea, bytea, timestamptz, timestamptz),
  sciscape_private.record_provider_claim(bytea, bytea, timestamptz, timestamptz),
  sciscape_private.record_account_check_failure(text, text, text, timestamptz),
  sciscape_private.reusable_account_claims(text),
  sciscape_private.record_revocation(bytea, bytea, timestamptz),
  sciscape_private.revocation_file(text, text),
  sciscape_private.publication_signature(text),
  sciscape_private.record_timestamp_proof(bytea, bytea, timestamptz, text, text, jsonb),
  sciscape_private.timestamp_proof_count(bytea),
  sciscape_private.timestamp_file(text),
  sciscape_private.record_report(text, text, text, text),
  sciscape_private.record_vote(bytea, bytea, bigint[], inet),
  sciscape_private.vote_account_hints(text, text),
  sciscape_private.enqueue_job(text, text, jsonb, boolean, timestamptz),
  sciscape_private.claim_jobs(text, integer, integer),
  sciscape_private.complete_job(bigint, uuid, jsonb),
  sciscape_private.fail_job(bigint, uuid, text, boolean, integer),
  sciscape_private.release_job(bigint, uuid, numeric),
  sciscape_private.schedule_source_rechecks(interval, integer),
  sciscape_private.rate_limit_take(text, integer, integer),
  sciscape_private.rate_limit_prune(interval),
  sciscape_private.lookup_sources(text),
  sciscape_private.publication_page_state(text),
  sciscape_private.publication_page_states(text[]),
  sciscape_private.prefix_lookup(text),
  sciscape_private.cache_versions()
to service_role;

-- Operator contract.
grant execute on function
  sciscape_private.setting(text),
  sciscape_private.block(text, text, text, text),
  sciscape_private.clear_block(text, text, text, text),
  sciscape_private.set_block(text, text, text, text, text),
  sciscape_private.review_report(uuid, text, text, text),
  sciscape_private.set_campaign_decision(text, text, text, text, text, text),
  sciscape_private.upsert_campaign_field(text, text, text, integer),
  sciscape_private.set_campaign_field_subject(text, text, text, boolean),
  sciscape_private.campaign_subject_matches(jsonb),
  sciscape_private.rebuild_derived(),
  sciscape_private.publication_page_state(text),
  sciscape_private.publication_page_states(text[]),
  sciscape_private.lookup_sources(text)
to sciscape_operator;
grant select on all tables in schema sciscape_private to sciscape_operator;
grant update (value, updated_at) on sciscape_private.settings to sciscape_operator;

-- Row-level security: deny by default. Table owners (migrations, SECURITY
-- DEFINER functions) bypass RLS; operators read through explicit policies.
alter table sciscape_private.settings enable row level security;
alter table sciscape_private.signing_keys enable row level security;
alter table sciscape_private.publications enable row level security;
alter table sciscape_private.locations enable row level security;
alter table sciscape_private.citations enable row level security;
alter table sciscape_private.revocations enable row level security;
alter table sciscape_private.account_claims enable row level security;
alter table sciscape_private.admission_claims enable row level security;
alter table sciscape_private.timestamp_proofs enable row level security;
alter table sciscape_private.block_events enable row level security;
alter table sciscape_private.reports enable row level security;
alter table sciscape_private.jobs enable row level security;
alter table sciscape_private.verification_locks enable row level security;
alter table sciscape_private.rate_limits enable row level security;

create policy operator_read on sciscape_private.settings for select to sciscape_operator using (true);
create policy operator_update on sciscape_private.settings for update to sciscape_operator using (true) with check (true);
create policy operator_read on sciscape_private.signing_keys for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.publications for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.locations for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.citations for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.revocations for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.account_claims for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.admission_claims for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.timestamp_proofs for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.block_events for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.reports for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.jobs for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.verification_locks for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.rate_limits for select to sciscape_operator using (true);

alter table sciscape_private.vote_events enable row level security;
create policy operator_read on sciscape_private.vote_events for select to sciscape_operator using (true);

alter table sciscape_private.vote_claims enable row level security;
create policy operator_read on sciscape_private.vote_claims for select to sciscape_operator using (true);

alter table sciscape_private.current_votes enable row level security;
create policy operator_read on sciscape_private.current_votes for select to sciscape_operator using (true);

alter table sciscape_private.catalog_snapshot_dirty enable row level security;
create policy operator_read on sciscape_private.catalog_snapshot_dirty for select to sciscape_operator using (true);

alter table sciscape_private.catalog_search_vectors enable row level security;
create policy operator_read on sciscape_private.catalog_search_vectors for select to sciscape_operator using (true);

alter table sciscape_private.catalog_totals_cache enable row level security;
create policy operator_read on sciscape_private.catalog_totals_cache for select to sciscape_operator using (true);

alter table sciscape_private.catalog_contributors_cache enable row level security;
create policy operator_read on sciscape_private.catalog_contributors_cache for select to sciscape_operator using (true);

alter table sciscape_private.citation_edges enable row level security;
create policy operator_read on sciscape_private.citation_edges for select to sciscape_operator using (true);

alter table sciscape_private.campaign_field_totals_cache enable row level security;
create policy operator_read on sciscape_private.campaign_field_totals_cache for select to sciscape_operator using (true);

alter table sciscape_private.campaign_field_activity_cache enable row level security;
create policy operator_read on sciscape_private.campaign_field_activity_cache for select to sciscape_operator using (true);

alter table sciscape_private.homepage_feed_cache enable row level security;
create policy operator_read on sciscape_private.homepage_feed_cache for select to sciscape_operator using (true);
alter table sciscape_private.homepage_byline_dirty enable row level security;
create policy operator_read on sciscape_private.homepage_byline_dirty for select to sciscape_operator using (true);

alter table sciscape_private.campaign_fields enable row level security;
create policy operator_read on sciscape_private.campaign_fields for select to sciscape_operator using (true);

alter table sciscape_private.campaign_field_subjects enable row level security;
create policy operator_read on sciscape_private.campaign_field_subjects for select to sciscape_operator using (true);

alter table sciscape_private.campaign_editorial_events enable row level security;
create policy operator_read on sciscape_private.campaign_editorial_events for select to sciscape_operator using (true);

alter table sciscape_private.active_blocks_cache enable row level security;
create policy operator_read on sciscape_private.active_blocks_cache for select to sciscape_operator using (true);

alter table sciscape_private.vote_counts_cache enable row level security;
create policy operator_read on sciscape_private.vote_counts_cache for select to sciscape_operator using (true);
alter table sciscape_private.author_vote_accounts enable row level security;
create policy operator_read on sciscape_private.author_vote_accounts for select to sciscape_operator using (true);

alter table sciscape_private.citation_counts_cache enable row level security;
create policy operator_read on sciscape_private.citation_counts_cache for select to sciscape_operator using (true);

alter table sciscape_private.effective_campaign_parents_cache enable row level security;
create policy operator_read on sciscape_private.effective_campaign_parents_cache for select to sciscape_operator using (true);

alter table sciscape_private.effective_campaign_fields_cache enable row level security;
create policy operator_read on sciscape_private.effective_campaign_fields_cache for select to sciscape_operator using (true);

-- Authorized discovery ratings. No API role can grant itself a key.
alter table sciscape_private.rating_grants enable row level security;
alter table sciscape_private.rating_events enable row level security;
create policy operator_read on sciscape_private.rating_grants for select to sciscape_operator using (true);
create policy operator_read on sciscape_private.rating_events for select to sciscape_operator using (true);
grant execute on function sciscape_private.record_rating(bytea, bytea, inet) to service_role;
alter table sciscape_private.rating_details enable row level security;
create policy operator_read on sciscape_private.rating_details for select to sciscape_operator using (true);
grant execute on function sciscape_private.record_rating_details(jsonb, inet) to service_role;
grant execute on function sciscape_private.record_rating_batch(jsonb, jsonb, inet) to service_role;
