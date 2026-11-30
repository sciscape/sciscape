-- Keep a mixed-version deployment safe. Older Functions keep the scalar
-- archive lookup and already support the fixed lease when the override is absent.
set local lock_timeout = '5s';

update sciscape_private.settings set value = value - 'verification_lease_seconds'
 where key = 'submissions' and value -> 'verification_lease_seconds' = '5'::jsonb;

create or replace function sciscape_private.acquire_verification_lock(p_id text, p_ttl_seconds integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_ttl integer := coalesce(p_ttl_seconds, (sciscape_private.setting('submissions') ->> 'verification_lock_seconds')::integer, 180);
  v_token uuid := gen_random_uuid();
  v_row sciscape_private.verification_locks%rowtype;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if v_ttl not between 1 and 900 then
    raise exception using errcode = '22023', message = 'lock ttl must be 1..900 seconds';
  end if;
  insert into sciscape_private.verification_locks as l (publication_id, owner_token, acquired_at, expires_at)
  values (p_id, v_token, v_now, v_now + make_interval(secs => v_ttl))
  on conflict (publication_id) do update
     set owner_token = excluded.owner_token, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at
   where l.expires_at <= v_now
  returning l.* into v_row;
  if v_row.owner_token is null then
    select * into v_row from sciscape_private.verification_locks l where l.publication_id = p_id;
    -- A live verifier can release early. Keep the same short retry hint while
    -- fixed and renewable callers overlap during a rolling deploy.
    return jsonb_build_object('acquired', false,
      'retry_after_seconds', least(coalesce(p_ttl_seconds, 5),
        greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now)))))::integer);
  end if;
  return jsonb_build_object('acquired', true, 'owner_token', v_row.owner_token, 'expires_at', v_row.expires_at, 'ttl_seconds', v_ttl);
end
$$;

create or replace function sciscape_private.record_submission(
  p_lock_token uuid,
  p_id text,
  p_manifest bytea,
  p_signature bytea,
  p_sci_json bytea,
  p_policy_version text,
  p_locations jsonb,
  p_claim_ids bigint[] default '{}',
  p_qualifying_claim_ids bigint[] default '{}',
  p_citation_target_keys text[] default '{}',
  p_requester_ip inet default null,
  p_proof jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_lock_expires timestamptz;
  v_proven_at timestamptz := (p_proof ->> 'gen_time')::timestamptz;
  v_stored jsonb;
  v_manifest jsonb;
  v_meta jsonb;
  v_x text;
  v_pub sciscape_private.publications%rowtype;
  v_loc jsonb;
  v_desc text;
  v_status text;
  v_checked timestamptz;
  v_reused boolean;
  v_passing jsonb := '[]';
  v_failed jsonb := '[]';
  v_skipped jsonb := '[]';
  v_registered text[] := '{}';
  v_seen text[] := '{}';
  v_blocked_sources integer := 0;
  v_transient integer := 0;
  v_citations jsonb;
  v_qualifying bigint[];
  v_claim_ids bigint[] := coalesce(p_claim_ids, '{}');
  v_qualifying_ids bigint[] := coalesce(p_qualifying_claim_ids, '{}');
  v_keys text[] := coalesce(p_citation_target_keys, '{}');
begin
  -- Coordinate visibility before taking row locks or reading block state.
  perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
  -- The caller must still own an unexpired verification lock. Holding the row
  -- lock until commit prevents a takeover while this transaction saves results.
  select l.expires_at into v_lock_expires
    from sciscape_private.verification_locks l
   where l.publication_id = p_id
     and l.owner_token = p_lock_token
     for update;
  if v_lock_expires is null or v_lock_expires <= clock_timestamp() then
    return sciscape_private.api_error(409, 'verification_lock_lost',
      'Verification lock expired or is held by another worker', true);
  end if;

  -- Integrity of the verified bytes (no network verification is repeated).
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if p_manifest is null or encode(sha256(p_manifest), 'hex') <> p_id then
    raise exception using errcode = '22023', message = 'manifest bytes do not match publication id';
  end if;
  if p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'signature must be 64 bytes';
  end if;
  v_manifest := sciscape_private.json_bytes(p_manifest);
  if v_manifest ->> 'schema' is distinct from 'sci-publication/0.1' then
    raise exception using errcode = '22023', message = 'unsupported manifest schema';
  end if;
  v_x := sciscape_private.jwk_x(v_manifest -> 'public_key');
  if p_sci_json is null or v_manifest #>> '{files,sci.json,sha256}' is distinct from encode(sha256(p_sci_json), 'hex') then
    raise exception using errcode = '22023', message = 'sci.json bytes do not match manifest';
  end if;
  v_meta := sciscape_private.json_bytes(p_sci_json);
  if jsonb_typeof(v_meta) <> 'object'
     or jsonb_typeof(v_meta -> 'title') is distinct from 'string'
     or jsonb_typeof(v_meta -> 'abstract') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'sci.json lacks title or abstract';
  end if;
  v_citations := coalesce(v_meta -> 'citations', '[]'::jsonb);
  if jsonb_typeof(v_citations) <> 'array' or jsonb_array_length(v_citations) <> cardinality(v_keys) then
    raise exception using errcode = '22023', message = 'citation target keys do not match sci.json citations';
  end if;
  if p_policy_version is null or length(p_policy_version) not between 1 and 64 then
    raise exception using errcode = '22023', message = 'policy version is required';
  end if;
  if p_locations is null or jsonb_typeof(p_locations) <> 'array' or jsonb_array_length(p_locations) = 0 then
    raise exception using errcode = '22023', message = 'at least one location result is required';
  end if;
  if not (v_qualifying_ids <@ v_claim_ids) then
    raise exception using errcode = '22023', message = 'qualifying claims must be a subset of claim ids';
  end if;

  -- Current blocks (DESIGN "Operator blocks"; step 6).
  if p_requester_ip is not null and sciscape_private.requester_blocked(p_requester_ip) then
    return sciscape_private.api_error(403, 'policy_refused', 'Requests from this address are blocked', false, 'requester_blocked');
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Publication is blocked', false, 'publication_blocked');
  end if;
  if sciscape_private.key_blocked(v_x) then
    return sciscape_private.api_error(403, 'policy_refused', 'Signing key is blocked', false, 'key_blocked');
  end if;

  -- Classify location results before any write.
  for v_loc in select value from jsonb_array_elements(p_locations) loop
    v_desc := v_loc ->> 'descriptor';
    v_status := coalesce(v_loc ->> 'status', 'ok');
    v_reused := coalesce((v_loc ->> 'reused')::boolean, false);
    v_checked := coalesce((v_loc ->> 'checked_at')::timestamptz, v_now);
    if v_desc is null or v_desc !~ '^https://[^/?#@\s]+(/[^\s]*)?$' or length(v_desc) > 2048 then
      raise exception using errcode = '22023', message = 'invalid descriptor URL';
    end if;
    if v_status not in ('ok', 'unreachable', 'missing', 'invalid') then
      raise exception using errcode = '22023', message = 'invalid location status';
    end if;
    if v_desc = any(v_seen) then
      raise exception using errcode = '22023', message = 'duplicate descriptor';
    end if;
    v_seen := v_seen || v_desc;

    if sciscape_private.source_blocked(v_desc) then
      v_blocked_sources := v_blocked_sources + 1;
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', 'source_blocked');
    elsif v_status = 'ok' and v_reused and not exists (
        select 1 from sciscape_private.locations l
         where l.publication_id = p_id and l.descriptor = v_desc and l.status = 'ok') then
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', 'reuse_unavailable');
    elsif v_status = 'ok' then
      v_passing := v_passing || jsonb_build_object('descriptor', v_desc, 'checked_at', v_checked, 'reused', v_reused);
    else
      if v_status = 'unreachable' then
        v_transient := v_transient + 1;
      end if;
      v_failed := v_failed || jsonb_build_object('descriptor', v_desc, 'status', v_status,
                                                'checked_at', v_checked, 'detail', left(v_loc ->> 'detail', 500));
      v_skipped := v_skipped || jsonb_build_object('descriptor', v_desc, 'reason', v_status);
    end if;
  end loop;

  -- Failed checks update already registered locations only; they never register.
  update sciscape_private.locations l
     set status = f ->> 'status',
         status_detail = f ->> 'detail',
         last_checked_at = (f ->> 'checked_at')::timestamptz
    from jsonb_array_elements(v_failed) f
   where l.publication_id = p_id and l.descriptor = f ->> 'descriptor';

  if jsonb_array_length(v_passing) = 0 then
    if v_transient > 0 then
      return sciscape_private.api_error(503, 'source_unavailable', 'No submitted location could be retrieved', true);
    elsif v_blocked_sources > 0 and jsonb_array_length(v_failed) = 0 then
      return sciscape_private.api_error(403, 'policy_refused', 'Submitted locations are blocked', false, 'source_blocked');
    end if;
    return sciscape_private.api_error(422, 'no_verified_location', 'No submitted location passed verification', false);
  end if;

  -- Serialize with revocation and other admissions of this key.
  insert into sciscape_private.signing_keys (x, public_key)
  values (v_x, jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', v_x))
  on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys k where k.x = v_x for update;

  insert into sciscape_private.publications (id, key_x, policy_version)
  values (p_id, v_x, p_policy_version)
  on conflict (id) do nothing;
  select * into v_pub from sciscape_private.publications p where p.id = p_id for update;
  if v_pub.key_x <> v_x then
    return sciscape_private.api_error(409, 'conflicting_state', 'Publication is registered with another key', false);
  end if;

  -- Register passing locations idempotently.
  insert into sciscape_private.locations as l
    (publication_id, descriptor, verified_at, policy_version, status, last_checked_at)
  select p_id, e ->> 'descriptor', (e ->> 'checked_at')::timestamptz, p_policy_version, 'ok', (e ->> 'checked_at')::timestamptz
    from jsonb_array_elements(v_passing) e
  on conflict (publication_id, descriptor) do update
     set verified_at = case when (select (e2 ->> 'reused')::boolean from jsonb_array_elements(v_passing) e2
                                    where e2 ->> 'descriptor' = l.descriptor)
                            then l.verified_at else excluded.verified_at end,
         policy_version = excluded.policy_version,
         status = 'ok',
         status_detail = null,
         last_checked_at = greatest(l.last_checked_at, excluded.last_checked_at);
  select array_agg(e ->> 'descriptor' order by e ->> 'descriptor') into v_registered
    from jsonb_array_elements(v_passing) e;

  -- Existing admission keeps its time and evidence.
  if v_pub.accepted_at is not null then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'accepted',
      'created', false, 'accepted_at', v_pub.accepted_at,
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  if exists (select 1 from sciscape_private.revocations r where r.key_x = v_x) then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'locations_recorded',
      'accepted_at', null, 'reason', 'revoked_key',
      'message', 'Locations registered. The signing key is revoked, which prevents new catalog admission.',
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  if exists (select 1 from unnest(v_claim_ids) i
              where not exists (select 1 from sciscape_private.account_claims c where c.id = i and c.key_x = v_x)) then
    raise exception using errcode = '22023', message = 'claim ids must reference claims of the signing key';
  end if;

  select array_agg(c.id order by c.id) into v_qualifying
    from sciscape_private.account_claims c
   where c.id = any(v_qualifying_ids)
     and (c.account_type = 'domain' or (c.account_type in ('github', 'huggingface') and c.provider_checked_at is not null))
     and c.key_x = v_x
     and c.expires_at > least(v_now, v_proven_at)
     and c.invalidated_at is null;
  if v_qualifying is null then
    return jsonb_build_object('ok', true, 'http_status', 200, 'id', p_id, 'status', 'locations_recorded',
      'accepted_at', null, 'reason', 'no_qualifying_association',
      'message', 'Locations registered. Catalog admission requires a qualifying association. Establish one and submit again.',
      'registered', to_jsonb(v_registered), 'skipped', v_skipped);
  end if;

  -- Admit: the four catalog fields are written together, once.
  update sciscape_private.publications
     set accepted_at = v_now,
         policy_version = p_policy_version,
         manifest = p_manifest,
         signature = p_signature,
         sci_json = p_sci_json,
         metadata = v_meta
   where id = p_id;

  insert into sciscape_private.citations (source_id, position, target, relations, reason, target_key)
  select p_id,
         (e.ord - 1)::integer,
         e.c ->> 'target',
         case when e.c ? 'relations' then array(select jsonb_array_elements_text(e.c -> 'relations')) end,
         e.c ->> 'reason',
         v_keys[e.ord]
    from jsonb_array_elements(v_citations) with ordinality as e(c, ord);

  insert into sciscape_private.admission_claims (publication_id, claim_id)
  select p_id, c.id
    from sciscape_private.account_claims c
   where c.id = any(v_claim_ids)
     and c.key_x = v_x
     and c.expires_at > least(v_now, v_proven_at)
     and c.invalidated_at is null
  on conflict do nothing;

  -- The proof that qualified an expired claim commits with the admission.
  if p_proof is not null then
    v_stored := sciscape_private.record_timestamp_proof(sha256(p_signature), decode(p_proof ->> 'proof', 'hex'),
      v_proven_at, p_proof ->> 'tsa', 'submission', coalesce(p_proof -> 'trust_result', '{}'::jsonb));
    if (v_stored ->> 'ok')::boolean is not true then
      raise exception using errcode = '22023', message = 'timestamp proof was not retained';
    end if;
  end if;

  perform sciscape_private.enqueue_job('timestamp', 'timestamp:' || p_id,
    jsonb_build_object('publication_id', p_id, 'signature_sha256', encode(sha256(p_signature), 'hex')));

  return jsonb_build_object('ok', true, 'http_status', 201, 'id', p_id, 'status', 'accepted',
    'created', true, 'accepted_at', v_now,
    'registered', to_jsonb(v_registered), 'skipped', v_skipped);
end
$$;

create function sciscape_private.reusable_locations(p_id text, p_descriptors text[])
returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(l.descriptor order by l.descriptor), '{}'::text[])
    from sciscape_private.locations l
   where l.publication_id = p_id and l.descriptor = any(p_descriptors) and l.status = 'ok'
$$;

create or replace function sciscape_private.refresh_citation_edges(p_sources text[])
returns void
language plpgsql
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
begin
  if cardinality(p_sources) = 0 then
    return;
  end if;
  if p_sources is null then
    perform pg_advisory_xact_lock(hashtextextended('sciscape:citation_edges', 0));
  else
    -- NO KEY UPDATE is compatible with foreign key checks on citations.
    perform p.id from sciscape_private.publications p
     where p.id = any(p_sources) order by p.id for no key update;
  end if;
  if p_sources is not null and not exists (
    select 1 from sciscape_private.citations c
     where c.source_id = any(p_sources) and c.target_key like 'sci:sha256:%'
  ) then
    -- Admissions with no digest citations need no source visibility lookup.
    -- This also removes stale edges when a source loses its final citation.
    delete from sciscape_private.citation_edges e where e.source_id = any(p_sources);
    return;
  end if;

  with sources as materialized (
    select v.id, v.accepted_at,
           (coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"campaign"}]'::jsonb
             or coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sci-campaign","code":"charter"}]'::jsonb) as is_campaign,
           coalesce(p.metadata -> 'categories', '[]'::jsonb) @> '[{"scheme":"sciscape","code":"workflow"}]'::jsonb as is_workflow
      from sciscape_private.visible_catalog v
      join sciscape_private.publications p on p.id = v.id
     where p_sources is null or v.id = any(p_sources)
  ), fresh as materialized (
    select distinct substr(c.target_key, 12) as target_id, s.id as source_id,
           s.accepted_at, s.is_campaign, s.is_workflow
      from sources s
      join sciscape_private.citations c on c.source_id = s.id
     where c.target_key like 'sci:sha256:%'
  ), removed as (
    delete from sciscape_private.citation_edges e
     where (p_sources is null or e.source_id = any(p_sources))
       and not exists (select 1 from fresh f where f.target_id = e.target_id and f.source_id = e.source_id)
  )
  insert into sciscape_private.citation_edges as e (target_id, source_id, source_accepted_at, source_is_campaign, source_is_workflow)
  select f.target_id, f.source_id, f.accepted_at, f.is_campaign, f.is_workflow
    from fresh f
   where not exists (select 1 from sciscape_private.citation_edges o
                      where o.target_id = f.target_id and o.source_id = f.source_id
                        and (o.source_accepted_at, o.source_is_campaign, o.source_is_workflow)
                            = (f.accepted_at, f.is_campaign, f.is_workflow))
  on conflict (target_id, source_id) do update
     set source_accepted_at = excluded.source_accepted_at,
         source_is_campaign = excluded.source_is_campaign,
         source_is_workflow = excluded.source_is_workflow
   where (e.source_accepted_at, e.source_is_campaign, e.source_is_workflow)
         is distinct from (excluded.source_accepted_at, excluded.source_is_campaign, excluded.source_is_workflow);
end
$$;

create table sciscape_private.catalog_snapshot_dirty (
  snapshot text not null check (snapshot in ('catalog', 'campaign_fields')),
  transaction_id xid8 not null,
  primary key (snapshot, transaction_id)
);
comment on table sciscape_private.catalog_snapshot_dirty is
  'Pending invalidations for each derived totals snapshot. Rebuilt after restore.';

create or replace function sciscape_private.invalidate_catalog_totals()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('catalog', pg_current_xact_id()), ('campaign_fields', pg_current_xact_id())
  on conflict do nothing;
  return null;
end
$$;

create or replace function sciscape_private.refresh_catalog_totals()
returns boolean
language plpgsql
security definer
set search_path = ''
-- Only the single background refresh gets this budget, never public queries.
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.catalog_totals_cache%rowtype;
  v_publications bigint;
  v_citations bigint;
  v_started timestamptz;
begin
  -- Competing refreshes skip immediately; readers keep the previous snapshot.
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:catalog_totals', 0)) then
    return false;
  end if;
  select * into strict v_cache from sciscape_private.catalog_totals_cache where singleton;
  if v_cache.updated_at > clock_timestamp() - interval '5 minutes'
     or (v_cache.updated_at is not null and not exists (
       select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'
     )) then
    return false;
  end if;

  v_started := clock_timestamp();
  -- The count and marker deletion see the same snapshot. A concurrent change
  -- remains pending, including a transaction that started earlier but commits later.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog'
  )
  select (select count(*) from sciscape_private.visible_catalog),
         (select count(*) from (select distinct c.source_id, c.target_key
                                  from sciscape_private.citations c
                                  join sciscape_private.visible_catalog v on v.id = c.source_id) d)
    into v_publications, v_citations;
  update sciscape_private.catalog_totals_cache
     set publications = v_publications, citations = v_citations, updated_at = v_started
   where singleton;
  return true;
end
$$;

create or replace function sciscape_private.invalidate_campaign_field_totals()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
  values ('campaign_fields', pg_current_xact_id()) on conflict do nothing;
  return null;
end
$$;

create or replace function sciscape_private.refresh_campaign_field_totals()
returns boolean
language plpgsql security definer set search_path = ''
set work_mem = '64MB'
as $$
declare
  v_cache sciscape_private.campaign_field_totals_cache%rowtype;
  v_paper_counts jsonb;
  v_started timestamptz;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('sciscape:campaign_field_totals', 0)) then
    return false;
  end if;

  select * into strict v_cache from sciscape_private.campaign_field_totals_cache where singleton;
  if v_cache.updated_at > clock_timestamp() - interval '5 minutes'
     or (v_cache.updated_at is not null and not exists (
       select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields'
     )) then
    return false;
  end if;

  v_started := clock_timestamp();
  -- Consume only the changes visible to the count, in the same statement.
  with consumed as (
    delete from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields'
  )
  select sciscape_private.campaign_field_paper_counts() into v_paper_counts;

  update sciscape_private.campaign_field_totals_cache
     set paper_counts = v_paper_counts, updated_at = v_started
   where singleton;
  return true;
end
$$;

-- Preserve either pending snapshot from the prior schema without rebuilding it in deployment.
insert into sciscape_private.catalog_snapshot_dirty (snapshot, transaction_id)
select 'catalog', pg_current_xact_id()
  from sciscape_private.catalog_totals_cache c
 where c.updated_at is null or c.revision <> c.refreshed_revision
union all
select 'campaign_fields', pg_current_xact_id()
  from sciscape_private.catalog_totals_cache c cross join sciscape_private.campaign_field_totals_cache f
 where f.updated_at is null or f.revision <> f.refreshed_revision or c.revision <> f.refreshed_catalog_revision;

alter table sciscape_private.catalog_totals_cache
  drop column revision, drop column refreshed_revision;
comment on table sciscape_private.catalog_totals_cache is
  'Derived public catalog totals. Rebuilt after restore.';
alter table sciscape_private.campaign_field_totals_cache
  drop column revision, drop column refreshed_revision, drop column refreshed_catalog_revision;

-- Store the vector used by ranking. Keep the existing expression index for
-- matching so deployment does not rewrite publications or rebuild that index.
create table sciscape_private.catalog_search_vectors (
  publication_id text collate "C" primary key references sciscape_private.publications(id) on delete cascade,
  stemmed_text tsvector not null
);
comment on table sciscape_private.catalog_search_vectors is
  'Derived ranking vectors. Recreated from publication metadata.';

create function sciscape_private.sync_catalog_search_vector()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.metadata is null then
    if tg_op = 'UPDATE' then
      delete from sciscape_private.catalog_search_vectors where publication_id = new.id;
    end if;
  else
    insert into sciscape_private.catalog_search_vectors as v (publication_id, stemmed_text)
    values (new.id, sciscape_private.catalog_stemmed_text(new.metadata))
    on conflict (publication_id) do update set stemmed_text = excluded.stemmed_text
      where v.stemmed_text is distinct from excluded.stemmed_text;
  end if;
  return null;
end
$$;

create trigger catalog_search_vector_changed
  after insert or update of metadata on sciscape_private.publications
  for each row execute function sciscape_private.sync_catalog_search_vector();

insert into sciscape_private.settings (key, value) values ('catalog_search_backfill', '""');

-- Process a bounded primary-key range; writes during the backfill use the trigger.
-- Return false only after reaching the end so cron can retire the job.
create function sciscape_private.backfill_catalog_search_vectors()
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_after text;
  v_next text;
begin
  select s.value #>> '{}' into v_after from sciscape_private.settings s
   where s.key = 'catalog_search_backfill' for update;
  if not found then return false; end if;

  with batch as materialized (
    select p.id, p.metadata from sciscape_private.publications p
     where p.id > v_after order by p.id limit 500
  ), filled as (
    insert into sciscape_private.catalog_search_vectors (publication_id, stemmed_text)
    select b.id, sciscape_private.catalog_stemmed_text(b.metadata) from batch b
     where b.metadata is not null and not exists (
       select 1 from sciscape_private.catalog_search_vectors v where v.publication_id = b.id
     )
    on conflict (publication_id) do nothing
  )
  select max(id) into v_next from batch;

  if v_next is null then
    delete from sciscape_private.settings where key = 'catalog_search_backfill';
    return false;
  end if;
  update sciscape_private.settings set value = to_jsonb(v_next), updated_at = clock_timestamp()
   where key = 'catalog_search_backfill';
  return true;
end
$$;

create or replace function sciscape_private.search_catalog_unscoped(p jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           -- Retired sort names are aliases, not separate ranking modes.
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           -- Older workers send a domain ID on its own.
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), current_account_keys as materialized (
    -- Resolve current claims once per search using the same rules as the byline.
    select distinct c.key_x
      from args a
      join sciscape_private.current_account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata
    from sciscape_private.publications pub
    cross join query a
    where pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
      and (a.prefix is null or starts_with(pub.id, a.prefix))
      and (a.key_x is null or pub.key_x = a.key_x)
      and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
        @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
      and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
      and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
        select 1 from sciscape_private.admission_claims ac
        join sciscape_private.account_claims c on c.id = ac.claim_id
        where ac.publication_id = pub.id
          and strpos(a.account, ':') > 1
          and c.account_type = split_part(a.account, ':', 1)
          and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
      and (a.publisher is null or exists (
        select 1 from sciscape_catalog_v1.publications display
        where display.id = pub.id and (
          exists (select 1 from jsonb_array_elements(display.publisher_names) n
                  where strpos(lower(n ->> 'name'), a.publisher) > 0)
          or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                  where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
        )))
  ), matches as (
    -- Normalize each text rank to [0, 1), then scale to a safe integer cursor.
    -- Scores depend only on this paper and query, never on other visible papers.
    select e.id, e.accepted_at,
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
    from eligible e
    join sciscape_private.visible_catalog visible on visible.id = e.id
    cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at
      from eligible e
      join sciscape_private.visible_catalog visible on visible.id = e.id
      where a.q is null and a.sort <> 'latest'
      offset 0
    ) n
    where a.q is null and a.sort <> 'latest'
    union all
    select n.id, n.accepted_at, 0::bigint from query a
    cross join lateral (
      select e.id, e.accepted_at from eligible e
      where (a.after_date is null or (e.accepted_at, e.id) < (a.after_date, a.after_id))
        -- Keep the visibility check inside the date-ordered index scan.
        and exists (
          select 1 from sciscape_private.visible_catalog visible where visible.id = e.id
          offset 0
        )
      order by e.accepted_at desc, e.id desc limit 21
    ) n
    where a.q is null and a.sort = 'latest'
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      else coalesce(c.n, 0)
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and e.target_id = m.id
        and e.source_accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value)
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d
$$;

create or replace function sciscape_private.search_catalog_scoped(p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set plan_cache_mode = force_custom_plan
as $$
declare
  v_scope text := lower(btrim(coalesce(p ->> 'campaign', '')));
  v_contributions_only boolean := coalesce((p ->> 'contributions_only')::boolean, false);
  v_max_charters integer := greatest(1, coalesce((sciscape_private.setting('campaign_scope') ->> 'max_charters')::integer, 500));
  v_is_field boolean := false;
  v_charter_ids text[] := '{}'::text[];
  v_subject_keys text[] := '{}'::text[];
  v_newest_ids text[];
  v_result jsonb;
begin
  select exists (select 1 from sciscape_private.campaign_fields f where f.slug = v_scope) into v_is_field;

  if v_is_field then
    if not v_contributions_only then
      select coalesce(array_agg(distinct s.scheme || ':' || s.code_pattern order by s.scheme || ':' || s.code_pattern), '{}'::text[])
        into v_subject_keys
        from sciscape_private.campaign_field_subjects s
       where s.field_slug = v_scope;
    end if;

    -- Use the same effective placements as the directory. A direct digest
    -- scope follows the campaign graph itself.
    with field_charters as materialized (
      select campaign_id from sciscape_private.effective_campaign_fields
      where field_slug = v_scope
    ), expanded as (
      select campaign_id as id from field_charters
      union
      select eq.alias_id
        from field_charters fc
        join sciscape_private.campaign_equivalents eq on eq.canonical_id = fc.campaign_id
    )
    select coalesce(array_agg(id order by id), '{}'::text[])
      into v_charter_ids
      from expanded;

  elsif v_scope ~ '^[0-9a-f]{64}$' then
    v_charter_ids := sciscape_private.campaign_branch_charters(v_scope);

    if v_charter_ids is null then
      raise exception using errcode = 'P0002', message = 'unknown campaign scope';
    end if;
  else
    raise exception using errcode = 'P0002', message = 'unknown campaign scope';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) > v_max_charters then
    raise exception using errcode = '54000', message = 'campaign scope exceeds maximum reachable charters';
  end if;

  if coalesce(cardinality(v_charter_ids), 0) = 0 and coalesce(cardinality(v_subject_keys), 0) = 0 then
    return '[]'::jsonb;
  end if;

  -- A common field usually fills a newest-first page near the start of
  -- the admission index. Try a bounded prefix, then use exact full membership
  -- for sparse fields, text queries, and alternate sorts.
  if v_is_field and cardinality(v_subject_keys) > 0
     and coalesce(p ->> 'sort', 'latest') = 'latest'
     and nullif(left(p ->> 'q', 300), '') is null
     and p ->> 'prefix' is null and p ->> 'scheme' is null and p ->> 'key' is null
     and p ->> 'account' is null and p ->> 'domain' is null
     and p ->> 'publisher' is null and coalesce(p -> 'tags', '[]'::jsonb) = '[]'::jsonb
     and coalesce((p #>> '{after,count}')::bigint, 0) = 0 then
    with recent as materialized (
      select pub.id, pub.accepted_at, pub.metadata -> 'categories' as categories
        from sciscape_private.publications pub
       where pub.accepted_at between coalesce((p ->> 'since')::timestamptz, '-infinity'::timestamptz)
         and least(coalesce((p ->> 'asOf')::timestamptz, now()),
                   coalesce((p #>> '{after,accepted_at}')::timestamptz, 'infinity'::timestamptz))
         and (p #>> '{after,accepted_at}' is null or
           (pub.accepted_at, pub.id) < ((p #>> '{after,accepted_at}')::timestamptz, p #>> '{after,id}'))
       order by pub.accepted_at desc, pub.id desc
       limit 256
    ), page as (
      select r.id, r.accepted_at
        from recent r
       where not sciscape_private.is_campaign_categories(r.categories)
         and exists (select 1 from sciscape_private.visible_catalog v where v.id = r.id)
         and (
           exists (select 1 from sciscape_private.citation_edges e
                    where e.source_id = r.id and e.target_id = any(v_charter_ids))
           or (sciscape_private.category_match_keys(r.categories) && v_subject_keys and exists (
             select 1 from sciscape_private.campaign_subject_matches(r.categories) sm where sm.field_slug = v_scope
           ))
         )
       order by r.accepted_at desc, r.id desc
       limit 21
    )
    select array_agg(id order by accepted_at desc, id desc) into v_newest_ids from page;

    -- The prefix is safe only when it fills the page, including the lookahead.
    if cardinality(v_newest_ids) < 21 then
      v_newest_ids := null;
    end if;
  end if;

  with args as (
    select nullif(left(p ->> 'q', 300), '') as q,
           case coalesce(p ->> 'sort', 'latest')
             when 'cited24h' then 'cited'
             when 'cited48h' then 'cited'
             when 'cited7d' then 'cited'
             when 'upvoted' then 'rated'
             else coalesce(p ->> 'sort', 'latest') end as sort,
           (p ->> 'since')::timestamptz as since,
           coalesce((p ->> 'asOf')::timestamptz, now()) as as_of,
           p ->> 'prefix' as prefix,
           p ->> 'scheme' as scheme,
           p ->> 'code' as code,
           p ->> 'key' as key_x,
           coalesce(p ->> 'account', 'domain:' || (p ->> 'domain')) as account,
           lower(left(p ->> 'publisher', 80)) as publisher,
           array(select jsonb_array_elements_text(coalesce(p -> 'tags', '[]'))) as tags,
           (p #>> '{after,accepted_at}')::timestamptz as after_date,
           p #>> '{after,id}' as after_id,
           coalesce((p #>> '{after,count}')::bigint, 0) as after_count
  ), query as (
    select args.*, websearch_to_tsquery('simple', q) as exact_query,
           websearch_to_tsquery('english', q) as stemmed_query
    from args
  ), current_account_keys as materialized (
    -- Resolve current claims once per search using the same rules as the byline.
    select distinct c.key_x
      from args a
      join sciscape_private.current_account_claims c
        on c.account_type = split_part(a.account, ':', 1)
       and c.account_id = substr(a.account, strpos(a.account, ':') + 1)
     where strpos(a.account, ':') > 1
  ), campaign_hits as materialized (
    select e.source_id as id,
           array_agg(e.target_id order by e.target_id) as cited_ids
      from sciscape_private.citation_edges e
     where e.target_id = any(v_charter_ids)
       and (v_newest_ids is null or e.source_id = any(v_newest_ids))
       and not e.source_is_campaign
     group by e.source_id
  ), subject_candidates as materialized (
    -- The GIN index narrows the candidates. Resolve specificity once for
    -- each distinct category array, then join the results back to the papers.
    select pub.id, pub.metadata -> 'categories' as categories
      from sciscape_private.publications pub
     where cardinality(v_subject_keys) > 0
       and (v_newest_ids is null or pub.id = any(v_newest_ids))
       and pub.accepted_at is not null
       and not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and sciscape_private.category_match_keys(pub.metadata -> 'categories') && v_subject_keys
  ), subject_categories as materialized (
    select distinct categories from subject_candidates
  ), matched_categories as materialized (
    select c.categories
      from subject_categories c
     where exists (
       select 1 from sciscape_private.campaign_subject_matches(c.categories) sm
        where sm.field_slug = v_scope
     )
  ), subject_hits as (
    select c.id
      from subject_candidates c
      join matched_categories m using (categories)
  ), scoped_membership as materialized (
    select coalesce(ch.id, sh.id) as id,
           coalesce(ch.cited_ids, '{}'::text[]) as cited_ids,
           (sh.id is not null) as subject_matched
      from campaign_hits ch
      full outer join subject_hits sh on sh.id = ch.id
  ), eligible as not materialized (
    select pub.id, pub.accepted_at, pub.search_text, pub.metadata,
           sm.cited_ids, sm.subject_matched
      from scoped_membership sm
      join sciscape_private.publications pub on pub.id = sm.id
      join sciscape_private.visible_catalog visible on visible.id = pub.id
      cross join query a
     where not sciscape_private.is_campaign_categories(pub.metadata -> 'categories')
       and pub.accepted_at <= a.as_of and (a.since is null or pub.accepted_at >= a.since)
       and (a.prefix is null or starts_with(pub.id, a.prefix))
       and (a.key_x is null or pub.key_x = a.key_x)
       and (a.scheme is null or coalesce(pub.metadata -> 'categories', '[]'::jsonb)
         @> jsonb_build_array(jsonb_build_object('scheme', a.scheme, 'code', a.code)))
       and (cardinality(a.tags) = 0 or sciscape_private.keyword_tags(pub.metadata -> 'keywords') @> a.tags)
       and (a.account is null or pub.key_x in (select key_x from current_account_keys) or exists (
         select 1 from sciscape_private.admission_claims ac
         join sciscape_private.account_claims c on c.id = ac.claim_id
         where ac.publication_id = pub.id
           and strpos(a.account, ':') > 1
           and c.account_type = split_part(a.account, ':', 1)
           and c.account_id = substr(a.account, strpos(a.account, ':') + 1)))
       and (a.publisher is null or exists (
         select 1 from sciscape_catalog_v1.publications display
         where display.id = pub.id and (
           exists (select 1 from jsonb_array_elements(display.publisher_names) n
                   where strpos(lower(n ->> 'name'), a.publisher) > 0)
           or exists (select 1 from jsonb_array_elements(display.admission_accounts || display.current_accounts) c
                   where c ->> 'type' = 'domain' and strpos(c ->> 'id', a.publisher) > 0)
         )))
  ), matches as (
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched,
      case when a.sort = 'relevance' then
        round(1000000000::numeric * (
          ts_rank(e.search_text, a.exact_query, 32)::numeric +
          ts_rank(coalesce((select v.stemmed_text from sciscape_private.catalog_search_vectors v
                              where v.publication_id = e.id),
                           sciscape_private.catalog_stemmed_text(e.metadata)), a.stemmed_query, 32)::numeric
        ))::bigint
      else 0::bigint end as relevance
    from eligible e cross join query a
    where a.q is not null and (e.search_text @@ a.exact_query
       or sciscape_private.catalog_stemmed_text(e.metadata) @@ a.stemmed_query)
  ), candidates as (
    select m.* from matches m cross join query a where a.q is not null
    union all
    select e.id, e.accepted_at, e.cited_ids, e.subject_matched, 0::bigint from eligible e cross join query a
    where a.q is null
  ), ranked as (
    select m.*, case a.sort
      when 'relevance' then m.relevance
      when 'rated' then coalesce(v.vote_score, 0)
      when 'cited' then coalesce(c.n, 0)
      else 0::bigint
    end as sort_value
    from candidates m cross join query a
    left join sciscape_private.vote_counts v on a.sort = 'rated' and v.publication_id = m.id
    left join lateral (
      select count(*) as n from sciscape_private.citation_edges e
      where a.sort = 'cited'
        and e.target_id = m.id
        and e.source_accepted_at <= a.as_of
    ) c on true
  ), page as materialized (
    select r.* from ranked r cross join query a
    where a.after_date is null or (r.sort_value, r.accepted_at, r.id) < (a.after_count, a.after_date, a.after_id)
    order by r.sort_value desc, r.accepted_at desc, r.id desc
    limit 21
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('id', d.id, 'public_key', d.public_key, 'title', d.title, 'abstract', d.abstract,
      'categories', d.categories, 'keywords', d.keywords, 'display', d.display, 'accepted_at', d.accepted_at,
      'proven_at', d.proven_at, 'admission_accounts', d.admission_accounts, 'current_accounts', d.current_accounts,
      'publisher_names', d.publisher_names, 'revoked', d.revoked, 'descriptors', d.descriptors,
      'citing_publications', d.citing_publications, 'upvotes', d.upvotes, 'downvotes', d.downvotes,
      'sort_value', page.sort_value,
      'match_reasons', jsonb_build_object(
        'subjects', case when page.subject_matched then coalesce((
          select jsonb_agg(jsonb_build_object('scheme', sm.scheme, 'code', sm.code) order by sm.scheme, sm.code)
            from sciscape_private.campaign_subject_matches(d.categories) sm
           where sm.field_slug = v_scope
        ), '[]'::jsonb) else '[]'::jsonb end,
        'campaigns', case when cardinality(page.cited_ids) > 0 then coalesce((
          select jsonb_agg(jsonb_build_object(
                   'cited_id', cid,
                   'canonical_id', coalesce(cc.canonical_id, cid),
                   'title', cp.metadata ->> 'title'
                 ) order by cid)
            from unnest(page.cited_ids) as cid
            join sciscape_private.publications cp on cp.id = cid
            left join sciscape_private.campaign_canonical cc on cc.id = cid
        ), '[]'::jsonb) else '[]'::jsonb end
      ))
    order by page.sort_value desc, page.accepted_at desc, page.id desc), '[]'::jsonb)
    into v_result
  from page
  cross join lateral (
    select * from sciscape_catalog_v1.publications d where d.id = page.id offset 0
  ) d;

  return v_result;
end
$$;

alter table sciscape_private.catalog_snapshot_dirty enable row level security;
create policy operator_read on sciscape_private.catalog_snapshot_dirty for select to sciscape_operator using (true);
alter table sciscape_private.catalog_search_vectors enable row level security;
create policy operator_read on sciscape_private.catalog_search_vectors for select to sciscape_operator using (true);
revoke all on sciscape_private.catalog_snapshot_dirty, sciscape_private.catalog_search_vectors
  from public, anon, authenticated, service_role;
grant select on sciscape_private.catalog_snapshot_dirty, sciscape_private.catalog_search_vectors to sciscape_operator;
revoke all on function sciscape_private.reusable_locations(text, text[]),
  sciscape_private.sync_catalog_search_vector(), sciscape_private.backfill_catalog_search_vectors()
  from public, anon, authenticated, service_role;
grant execute on function sciscape_private.reusable_locations(text, text[]) to service_role;
