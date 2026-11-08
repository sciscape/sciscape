-- Migration 20261107120000: initial Sciscape schema.
-- Baseline built from supabase/schemas/*.sql at the time of writing.
-- Never edit an applied migration; add a new one (docs/data.md).

-- ====================================================================
-- Source: supabase/schemas/00_access_roles.sql
-- ====================================================================

-- Access, part 1: schemas and Sciscape roles.
--
-- Supabase provides anon, authenticated, service_role, and authenticator.
-- Sciscape adds sciscape_operator for moderation. Grants, RLS, and default
-- privileges live in 90_access_grants.sql so they apply after all objects exist.

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'sciscape_operator') then
    create role sciscape_operator nologin;
  end if;
end
$$;

create schema sciscape_private;
comment on schema sciscape_private is
  'Stored records and internal functions. Not exposed through PostgREST; service_role and sciscape_operator only.';

create schema sciscape_catalog_v1;
comment on schema sciscape_catalog_v1 is
  'Public read-only catalog views (DESIGN.md "Catalog queries"). Exposed through PostgREST to anon.';

create schema sciscape_worker_v1;
comment on schema sciscape_worker_v1 is
  'Read-only lookup functions used by the Cloudflare Worker through PostgREST. Returns only data that public routes serve.';

-- ====================================================================
-- Source: supabase/schemas/05_common.sql
-- ====================================================================

-- Common: service settings and shared helpers used by every subject.

create table sciscape_private.settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
comment on table sciscape_private.settings is
  'Operator-tunable service policy. Edge functions read it with sciscape_private.setting(key).';

insert into sciscape_private.settings (key, value) values
  ('policy_version', '"2026-11-07"'),
  ('timestamp_authority', '{
     "url": "https://freetsa.org/tsr",
     "ca_certificate_url": "https://freetsa.org/files/cacert.pem",
     "rate_limit_bucket": "tsa:freetsa.org",
     "min_request_interval_ms": 1000
   }'),
  ('timestamp_proofs', '{"max_per_signature": 4}'),
  ('jobs', '{
     "backoff_base_seconds": 30,
     "backoff_max_seconds": 21600,
     "max_attempts": {"timestamp": 20, "source_recheck": 5}
   }'),
  ('submissions', '{"min_request_interval_ms": 1000, "verification_lock_seconds": 180}'),
  ('reports', '{"min_request_interval_ms": 10000}')
on conflict (key) do nothing;

create function sciscape_private.setting(p_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select s.value from sciscape_private.settings s where s.key = p_key
$$;

-- Uniform error object for contract functions. Matches the API error format in
-- DESIGN.md "Shared API behavior" so edge functions can forward it unchanged.
create function sciscape_private.api_error(
  p_http_status integer,
  p_code text,
  p_message text,
  p_retryable boolean,
  p_reason text default null
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'ok', false,
    'http_status', p_http_status,
    'reason', p_reason,
    'error', jsonb_build_object('code', p_code, 'message', p_message, 'retryable', p_retryable)
  ))
$$;

-- Parse signed JSON bytes. Edge functions already enforce SCI protocol section 7
-- (duplicate keys, surrogates); the database only needs the parsed object.
create function sciscape_private.json_bytes(p_bytes bytea)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_bytes is null then
    raise exception using errcode = '22023', message = 'JSON bytes are required';
  end if;
  return convert_from(p_bytes, 'UTF8')::jsonb;
exception
  when invalid_text_representation or character_not_in_repertoire or untranslatable_character then
    raise exception using errcode = '22023', message = 'invalid JSON bytes';
end
$$;

-- Validate an Ed25519 public JWK (SCI protocol section 5.1) and return its x.
create function sciscape_private.jwk_x(p_jwk jsonb)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_jwk is null
     or jsonb_typeof(p_jwk) <> 'object'
     or (select array_agg(k collate "C" order by k collate "C") from jsonb_object_keys(p_jwk) as k)
        <> array['crv', 'kty', 'x']::text[]
     or p_jwk ->> 'kty' is distinct from 'OKP'
     or p_jwk ->> 'crv' is distinct from 'Ed25519'
     or jsonb_typeof(p_jwk -> 'x') <> 'string'
     or (p_jwk ->> 'x') !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' then
    raise exception using errcode = '22023', message = 'invalid Ed25519 public JWK';
  end if;
  return p_jwk ->> 'x';
end
$$;

-- Domain identifier under SCI protocol section 5.2.2 (lowercase ASCII host name,
-- no final dot, not an IP address).
create function sciscape_private.is_domain_identifier(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is not null
     and length(p_value) <= 253
     and p_value ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'
     and p_value !~ '^[0-9.]+$'
$$;

-- ====================================================================
-- Source: supabase/schemas/10_publications.sql
-- ====================================================================

-- Publications: signing keys, registered publications, locations, citations,
-- and the submission contract (DESIGN.md "Publication submission and lookup").

create table sciscape_private.signing_keys (
  x text collate "C" primary key,
  public_key jsonb not null,
  first_seen_at timestamptz not null default now(),
  constraint signing_keys_x_format check (x ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
  constraint signing_keys_jwk check (public_key = jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', x))
);
comment on table sciscape_private.signing_keys is
  'One row per Ed25519 key seen in a verified manifest, claim, or revocation. Row lock serializes admission and revocation per key.';

create table sciscape_private.publications (
  id text collate "C" primary key,
  key_x text collate "C" not null references sciscape_private.signing_keys (x),
  registered_at timestamptz not null default now(),
  policy_version text not null,
  -- Catalog fields: set together once at first admission, null otherwise.
  accepted_at timestamptz,
  manifest bytea,
  signature bytea,
  sci_json bytea,
  -- Derived from sci_json; rebuilt by sciscape_private.rebuild_derived().
  metadata jsonb,
  search_text tsvector generated always as (
    setweight(to_tsvector('simple'::regconfig, coalesce(metadata ->> 'title', '')), 'A')
    || setweight(jsonb_to_tsvector('simple'::regconfig, coalesce(metadata -> 'keywords', '[]'::jsonb), '["string"]'::jsonb), 'B')
    || setweight(to_tsvector('simple'::regconfig, coalesce(metadata ->> 'abstract', '')), 'C')
  ) stored,
  constraint publications_id_format check (id ~ '^[0-9a-f]{64}$'),
  constraint publications_catalog_fields_together check (
    (accepted_at is null and manifest is null and signature is null and sci_json is null and metadata is null)
    or (accepted_at is not null and manifest is not null and signature is not null and sci_json is not null)
  ),
  constraint publications_signature_length check (signature is null or octet_length(signature) = 64),
  constraint publications_policy_version check (length(policy_version) between 1 and 64)
);
comment on table sciscape_private.publications is
  'One row per registered publication ID. Lookup-only rows keep only ID, key, and policy version; admitted rows add the four catalog fields.';

create index publications_key_x on sciscape_private.publications (key_x);
create index publications_accepted on sciscape_private.publications (accepted_at desc, id desc) where accepted_at is not null;
create index publications_search_text on sciscape_private.publications using gin (search_text);
create index publications_categories on sciscape_private.publications using gin ((metadata -> 'categories') jsonb_path_ops);
create index publications_signature_sha256 on sciscape_private.publications (sha256(signature)) where signature is not null;

-- accepted_at, manifest, signature, and sci_json are written once.
create function sciscape_private.publications_admission_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.accepted_at is not null and (
       new.accepted_at is distinct from old.accepted_at
       or new.manifest is distinct from old.manifest
       or new.signature is distinct from old.signature
       or new.sci_json is distinct from old.sci_json) then
    raise exception using errcode = '55000', message = 'catalog admission fields are immutable';
  end if;
  if new.key_x is distinct from old.key_x or new.id is distinct from old.id then
    raise exception using errcode = '55000', message = 'publication identity is immutable';
  end if;
  return new;
end
$$;

create trigger publications_admission_immutable
  before update on sciscape_private.publications
  for each row execute function sciscape_private.publications_admission_immutable();

create table sciscape_private.locations (
  publication_id text collate "C" not null references sciscape_private.publications (id),
  descriptor text not null,
  host text generated always as (lower(substring(descriptor from '^https://([^/:?#]+)'))) stored,
  registered_at timestamptz not null default now(),
  verified_at timestamptz not null,
  policy_version text not null,
  status text not null default 'ok',
  status_detail text,
  last_checked_at timestamptz not null,
  browser_report_at timestamptz,
  browser_report_reason text,
  primary key (publication_id, descriptor),
  constraint locations_descriptor_format check (
    descriptor ~ '^https://[^/?#@\s]+(/[^\s]*)?$' and length(descriptor) <= 2048
  ),
  constraint locations_status check (status in ('ok', 'unreachable', 'missing', 'invalid')),
  constraint locations_status_detail check (status_detail is null or length(status_detail) <= 500)
);
comment on table sciscape_private.locations is
  'Registered archive descriptors. status: ok (verified), unreachable (transient failure, still served), missing or invalid (omitted from lookup).';
comment on column sciscape_private.locations.verified_at is 'Time of the last successful SCI protocol 6.4 check.';
comment on column sciscape_private.locations.browser_report_at is 'Latest browser mirror_failure report; separate from server availability in status.';

create index locations_host on sciscape_private.locations (host);

create table sciscape_private.citations (
  source_id text collate "C" not null references sciscape_private.publications (id),
  position integer not null,
  target text not null,
  relations text[],
  reason text,
  target_key text collate "C" not null,
  primary key (source_id, position),
  constraint citations_position check (position between 0 and 999),
  constraint citations_target_key check (target_key ~ '^(sci:sha256:[0-9a-f]{64}|doi:\S+|https?://\S+)$'),
  constraint citations_relations check (
    relations is null or relations <@ array['uses', 'reviews', 'supports', 'challenges', 'supersedes']::text[]
  )
);
comment on table sciscape_private.citations is
  'Citations parsed from verified sci.json of admitted publications. target_key is derived by the shared TypeScript SCI library and supplied by the edge function.';

create index citations_target on sciscape_private.citations (target_key, source_id, position);
create index citations_relations on sciscape_private.citations using gin (relations);

-- Contract: record_submission (DESIGN steps 6-7). See docs/data.md for the full contract.
create function sciscape_private.record_submission(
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
  p_requester_ip inet default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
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
  -- The caller must still own an unexpired verification lock. Holding the row
  -- lock until commit prevents a takeover while this transaction saves results.
  perform 1
    from sciscape_private.verification_locks l
   where l.publication_id = p_id
     and l.owner_token = p_lock_token
     and l.expires_at > clock_timestamp()
     for update;
  if not found then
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
     and c.key_x = v_x
     and c.expires_at > v_now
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
     and c.expires_at > v_now
     and c.invalidated_at is null
  on conflict do nothing;

  perform sciscape_private.enqueue_job('timestamp', 'timestamp:' || p_id,
    jsonb_build_object('publication_id', p_id, 'signature_sha256', encode(sha256(p_signature), 'hex')));

  return jsonb_build_object('ok', true, 'http_status', 201, 'id', p_id, 'status', 'accepted',
    'created', true, 'accepted_at', v_now,
    'registered', to_jsonb(v_registered), 'skipped', v_skipped);
end
$$;

-- Contract: a repeat submission may reuse a successful check unless the location
-- has failed since (DESIGN "Publication submission and lookup").
create function sciscape_private.location_check_reusable(p_id text, p_descriptor text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from sciscape_private.locations l
     where l.publication_id = p_id and l.descriptor = p_descriptor and l.status = 'ok')
$$;

-- Contract: record a server recheck result (source-recheck worker).
create function sciscape_private.record_location_check(
  p_id text,
  p_descriptor text,
  p_status text,
  p_detail text default null,
  p_checked_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('ok', 'unreachable', 'missing', 'invalid') then
    raise exception using errcode = '22023', message = 'invalid location status';
  end if;
  update sciscape_private.locations l
     set status = p_status,
         status_detail = case when p_status = 'ok' then null else left(p_detail, 500) end,
         verified_at = case when p_status = 'ok' then p_checked_at else l.verified_at end,
         last_checked_at = p_checked_at
   where l.publication_id = p_id and l.descriptor = p_descriptor;
  if not found then
    return sciscape_private.api_error(404, 'not_found', 'Location is not registered', false);
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'descriptor', p_descriptor, 'status', p_status);
end
$$;

-- Recompute derived columns from stored bytes (after restore or checkpoint import).
create function sciscape_private.rebuild_derived()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update sciscape_private.publications p
     set metadata = sciscape_private.json_bytes(p.sci_json)
   where p.sci_json is not null
     and p.metadata is distinct from sciscape_private.json_bytes(p.sci_json);
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ====================================================================
-- Source: supabase/schemas/20_revocations.sql
-- ====================================================================

-- Revocations: verified key revocations (SCI protocol 5.3, 6.7, 8.1.2).

create table sciscape_private.revocations (
  key_x text collate "C" primary key references sciscape_private.signing_keys (x),
  record bytea not null,
  signature bytea not null,
  verified_at timestamptz not null default now(),
  constraint revocations_signature check (octet_length(signature) = 64),
  constraint revocations_record_size check (octet_length(record) <= 4096)
);
comment on table sciscape_private.revocations is
  'One verified revocation record and signature per key. Permanent: kept even if the source removes the files.';

create index revocations_signature_sha256 on sciscape_private.revocations (sha256(signature));

-- Contract: commit a revocation the edge function verified under SCI protocol 6.7.
-- Idempotent; serialized with admissions through the signing_keys row lock.
create function sciscape_private.record_revocation(
  p_record bytea,
  p_signature bytea,
  p_verified_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_record jsonb;
  v_x text;
  v_existing sciscape_private.revocations%rowtype;
  v_inserted integer;
begin
  v_record := sciscape_private.json_bytes(p_record);
  if v_record ->> 'schema' is distinct from 'sci-key-revocation/0.1'
     or (select array_agg(k collate "C" order by k collate "C") from jsonb_object_keys(v_record) k)
        <> array['public_key', 'schema']::text[] then
    raise exception using errcode = '22023', message = 'invalid revocation record';
  end if;
  if p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'signature must be 64 bytes';
  end if;
  v_x := sciscape_private.jwk_x(v_record -> 'public_key');

  insert into sciscape_private.signing_keys (x, public_key)
  values (v_x, jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', v_x))
  on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys k where k.x = v_x for update;

  insert into sciscape_private.revocations (key_x, record, signature, verified_at)
  values (v_x, p_record, p_signature, p_verified_at)
  on conflict (key_x) do nothing;
  get diagnostics v_inserted = row_count;

  select * into v_existing from sciscape_private.revocations r where r.key_x = v_x;
  return jsonb_build_object('ok', true, 'http_status', 200, 'x', v_x, 'status', 'revoked',
    'created', v_inserted = 1,
    'verified_at', v_existing.verified_at,
    'signature_sha256', encode(sha256(v_existing.signature), 'hex'));
end
$$;

-- Contract: revocation lookup bytes (SCI protocol 8.1.2). Null means 404; a
-- missing record never proves that a key was not revoked. Moderation blocks do
-- not suppress this route.
create function sciscape_private.revocation_file(p_x text, p_file text)
returns bytea
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rev sciscape_private.revocations%rowtype;
begin
  select * into v_rev from sciscape_private.revocations r where r.key_x = p_x;
  if not found then
    return null;
  end if;
  case p_file
    when 'revocation.json' then return v_rev.record;
    when 'revocation.json.sig' then return v_rev.signature;
    when 'revocation.json.sig.tsr' then
      return (select string_agg(t.proof, ''::bytea order by t.gen_time, t.id)
                from sciscape_private.timestamp_proofs t
               where t.signature_sha256 = sha256(v_rev.signature));
    else return null;
  end case;
end
$$;

-- ====================================================================
-- Source: supabase/schemas/30_identity.sql
-- ====================================================================

-- Identity: verified key-account claims and admission-time evidence.

create table sciscape_private.account_claims (
  id bigint generated always as identity primary key,
  key_x text collate "C" not null references sciscape_private.signing_keys (x),
  account_type text not null,
  account_id text not null,
  claim bytea not null,
  signature bytea not null,
  claim_sha256 bytea generated always as (sha256(claim)) stored,
  expires_at timestamptz not null,
  first_verified_at timestamptz not null default now(),
  checked_at timestamptz not null default now(),
  invalidated_at timestamptz,
  constraint account_claims_unique unique (key_x, account_type, account_id, claim_sha256),
  constraint account_claims_type check (account_type ~ '^[a-z][a-z0-9-]{0,31}$'),
  constraint account_claims_id check (length(account_id) between 1 and 255),
  constraint account_claims_signature check (octet_length(signature) = 64),
  constraint account_claims_size check (octet_length(claim) <= 16384)
);
comment on table sciscape_private.account_claims is
  'Signed claims verified under SCI protocol 6.6. History is retained; renewed claims add rows. invalidated_at marks a failed recheck.';

create index account_claims_account on sciscape_private.account_claims (account_type, account_id);
create index account_claims_key on sciscape_private.account_claims (key_x);

create table sciscape_private.admission_claims (
  publication_id text collate "C" not null references sciscape_private.publications (id),
  claim_id bigint not null references sciscape_private.account_claims (id),
  primary key (publication_id, claim_id)
);
comment on table sciscape_private.admission_claims is 'Claims verified at catalog admission (admission_accounts).';

create index admission_claims_claim on sciscape_private.admission_claims (claim_id);

-- Claims currently verified under SCI protocol 6.6: unexpired, not invalidated
-- by a failed recheck, and no known revocation for the key.
create view sciscape_private.current_account_claims as
select c.*
  from sciscape_private.account_claims c
 where c.expires_at > now()
   and c.invalidated_at is null
   and not exists (select 1 from sciscape_private.revocations r where r.key_x = c.key_x);

-- Contract: record a claim the edge function verified under SCI protocol 6.6.
-- Key, account, and expiry are read from the claim bytes.
create function sciscape_private.record_account_claim(
  p_claim bytea,
  p_signature bytea,
  p_checked_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim jsonb;
  v_x text;
  v_type text;
  v_id text;
  v_expires timestamptz;
  v_row record;
begin
  v_claim := sciscape_private.json_bytes(p_claim);
  if v_claim ->> 'schema' is distinct from 'sci-key-claim/0.1'
     or jsonb_typeof(v_claim -> 'account') is distinct from 'object'
     or (select array_agg(k collate "C" order by k collate "C") from jsonb_object_keys(v_claim -> 'account') k)
        <> array['id', 'type']::text[]
     or jsonb_typeof(v_claim -> 'account' -> 'type') <> 'string'
     or jsonb_typeof(v_claim -> 'account' -> 'id') <> 'string'
     or jsonb_typeof(v_claim -> 'expires') is distinct from 'string' then
    raise exception using errcode = '22023', message = 'invalid claim record';
  end if;
  if p_signature is null or octet_length(p_signature) <> 64 then
    raise exception using errcode = '22023', message = 'signature must be 64 bytes';
  end if;
  v_x := sciscape_private.jwk_x(v_claim -> 'public_key');
  v_type := v_claim #>> '{account,type}';
  v_id := v_claim #>> '{account,id}';
  v_expires := (v_claim ->> 'expires')::timestamptz;
  if v_type = 'domain' and not sciscape_private.is_domain_identifier(v_id) then
    raise exception using errcode = '22023', message = 'invalid domain account identifier';
  end if;

  if v_expires <= now() then
    return sciscape_private.api_error(422, 'claim_expired', 'Claim has expired', false);
  end if;
  -- A blocked account must not gain an association (DESIGN "Operator blocks").
  if sciscape_private.account_blocked(v_type, v_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Account is blocked', false, 'account_blocked');
  end if;

  insert into sciscape_private.signing_keys (x, public_key)
  values (v_x, jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', v_x))
  on conflict (x) do nothing;
  perform 1 from sciscape_private.signing_keys k where k.x = v_x for update;

  if exists (select 1 from sciscape_private.revocations r where r.key_x = v_x) then
    return sciscape_private.api_error(422, 'revoked_key', 'Signing key is revoked', false);
  end if;

  insert into sciscape_private.account_claims as c
    (key_x, account_type, account_id, claim, signature, expires_at, first_verified_at, checked_at)
  values (v_x, v_type, v_id, p_claim, p_signature, v_expires, p_checked_at, p_checked_at)
  on conflict (key_x, account_type, account_id, claim_sha256) do update
     set checked_at = greatest(c.checked_at, excluded.checked_at),
         invalidated_at = null
  returning c.id, (c.xmax = 0) as created into v_row;

  return jsonb_build_object('ok', true, 'claim_id', v_row.id, 'created', v_row.created,
    'key_x', v_x, 'account', jsonb_build_object('type', v_type, 'id', v_id), 'expires_at', v_expires);
end
$$;

-- Contract: a recheck could not retrieve or verify the claim; end its current status.
create function sciscape_private.record_account_check_failure(
  p_key_x text,
  p_account_type text,
  p_account_id text,
  p_checked_at timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update sciscape_private.account_claims c
     set invalidated_at = p_checked_at
   where c.key_x = p_key_x
     and c.account_type = p_account_type
     and c.account_id = p_account_id
     and c.invalidated_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- Contract: reusable verified associations for a key (submission step 5).
create function sciscape_private.reusable_account_claims(p_key_x text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'claim_id', c.id,
           'account', jsonb_build_object('type', c.account_type, 'id', c.account_id),
           'expires_at', c.expires_at,
           'checked_at', c.checked_at) order by c.id), '[]'::jsonb)
    from sciscape_private.current_account_claims c
   where c.key_x = p_key_x
$$;

-- ====================================================================
-- Source: supabase/schemas/40_timestamps.sql
-- ====================================================================

-- Timestamps: retained trusted RFC 3161 proofs (SCI protocol 6.5, 6.8, 8.1.3).

create table sciscape_private.timestamp_proofs (
  id bigint generated always as identity primary key,
  signature_sha256 bytea not null,
  proof bytea not null,
  proof_sha256 bytea generated always as (sha256(proof)) stored,
  gen_time timestamptz not null,
  tsa text not null,
  trust_result jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now(),
  source text not null,
  constraint timestamp_proofs_unique unique (signature_sha256, proof_sha256),
  constraint timestamp_proofs_signature_sha256 check (octet_length(signature_sha256) = 32),
  constraint timestamp_proofs_size check (octet_length(proof) between 1 and 65536),
  constraint timestamp_proofs_tsa check (length(tsa) between 1 and 500),
  constraint timestamp_proofs_source check (source in ('job', 'submission', 'revocation'))
);
comment on table sciscape_private.timestamp_proofs is
  'Distinct trusted TimeStampResp values per signature hash (publication or revocation signature). Bounded by settings.timestamp_proofs.max_per_signature.';

-- Contract: signature of an admitted publication, needed to check submitted
-- proofs (POST /api/submit/timestamp). Null means 404.
create function sciscape_private.publication_signature(p_id text)
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select p.signature from sciscape_private.publications p
   where p.id = p_id and p.accepted_at is not null
$$;

-- Contract: retain one proof already verified under SCI protocol 6.8 and the
-- trust policy. Duplicate bytes count as a successful repeat.
create function sciscape_private.record_timestamp_proof(
  p_signature_sha256 bytea,
  p_proof bytea,
  p_gen_time timestamptz,
  p_tsa text,
  p_source text,
  p_trust_result jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer := coalesce((sciscape_private.setting('timestamp_proofs') ->> 'max_per_signature')::integer, 4);
  v_count integer;
  v_inserted integer;
begin
  if p_signature_sha256 is null or octet_length(p_signature_sha256) <> 32 then
    raise exception using errcode = '22023', message = 'signature hash must be 32 bytes';
  end if;
  if not exists (select 1 from sciscape_private.publications p
                  where p.signature is not null and sha256(p.signature) = p_signature_sha256)
     and not exists (select 1 from sciscape_private.revocations r where sha256(r.signature) = p_signature_sha256) then
    return sciscape_private.api_error(404, 'not_found', 'No admitted publication or revocation has this signature', false);
  end if;

  -- Serialize retention decisions per signature.
  perform pg_advisory_xact_lock(hashtextextended('timestamp:' || encode(p_signature_sha256, 'hex'), 0));

  if exists (select 1 from sciscape_private.timestamp_proofs t
              where t.signature_sha256 = p_signature_sha256 and t.proof_sha256 = sha256(p_proof)) then
    select count(*) into v_count from sciscape_private.timestamp_proofs t where t.signature_sha256 = p_signature_sha256;
    return jsonb_build_object('ok', true, 'status', 'already_retained', 'retained_count', v_count);
  end if;

  select count(*) into v_count from sciscape_private.timestamp_proofs t where t.signature_sha256 = p_signature_sha256;
  if v_count >= v_max then
    return jsonb_build_object('ok', true, 'status', 'limit_reached', 'retained_count', v_count);
  end if;

  insert into sciscape_private.timestamp_proofs (signature_sha256, proof, gen_time, tsa, trust_result, source)
  values (p_signature_sha256, p_proof, p_gen_time, p_tsa, coalesce(p_trust_result, '{}'::jsonb), p_source)
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  return jsonb_build_object('ok', true, 'status', 'retained', 'retained_count', v_count + v_inserted);
end
$$;

-- Contract: number of retained proofs for a signature hash (timestamp job skips
-- acquisition when one is already retained).
create function sciscape_private.timestamp_proof_count(p_signature_sha256 bytea)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from sciscape_private.timestamp_proofs t where t.signature_sha256 = p_signature_sha256
$$;

-- ====================================================================
-- Source: supabase/schemas/50_moderation.sql
-- ====================================================================

-- Moderation: operator block history, the single visibility rule, and reports
-- (DESIGN.md "Reports and moderation").

create table sciscape_private.block_events (
  id bigint generated always as identity primary key,
  target_type text not null,
  target_value text not null,
  action text not null,
  reason text not null,
  operator text not null,
  created_at timestamptz not null default now(),
  constraint block_events_target_type check (
    target_type in ('publication', 'key', 'account', 'domain_pattern', 'source', 'source_host', 'requester')
  ),
  constraint block_events_target_value check (length(target_value) between 1 and 2048),
  constraint block_events_action check (action in ('block', 'clear')),
  constraint block_events_reason check (length(btrim(reason)) between 1 and 2000),
  constraint block_events_operator check (length(btrim(operator)) between 1 and 200)
);
comment on table sciscape_private.block_events is
  'Append-only block and clear history. The latest event per target decides whether the block is active.';
comment on column sciscape_private.block_events.target_value is
  'publication: 64-hex id; key: JWK x; account: <type>:<id>; domain_pattern: *.<domain>; source: descriptor URL; source_host: host or *.<host>; requester: CIDR.';

create index block_events_target on sciscape_private.block_events (target_type, target_value, id desc);

create function sciscape_private.block_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '55000', message = 'block_events is append-only';
end
$$;

create trigger block_events_append_only
  before update or delete on sciscape_private.block_events
  for each row execute function sciscape_private.block_events_append_only();

create view sciscape_private.active_blocks as
select e.id as event_id, e.target_type, e.target_value, e.reason, e.operator, e.created_at as blocked_at
  from (select distinct on (b.target_type, b.target_value) b.*
          from sciscape_private.block_events b
         order by b.target_type, b.target_value, b.id desc) e
 where e.action = 'block';

-- Keys blocked directly, through any retained verified association with a
-- blocked account, or through a matching domain pattern. Claim expiry, claim
-- removal, and revocation do not clear these blocks.
create view sciscape_private.blocked_signing_keys as
select b.target_value as key_x
  from sciscape_private.active_blocks b
 where b.target_type = 'key'
union
select c.key_x
  from sciscape_private.account_claims c
  join sciscape_private.active_blocks b
    on b.target_type = 'account' and b.target_value = c.account_type || ':' || c.account_id
union
select c.key_x
  from sciscape_private.account_claims c
  join sciscape_private.active_blocks b
    on b.target_type = 'domain_pattern'
   and c.account_type = 'domain'
   and right(c.account_id, length(b.target_value) - 1) = substr(b.target_value, 2);

-- THE visibility rule. Every public read path (catalog views, pages, source
-- lookup, prefix lookup, citation previews, reader access, sitemaps) uses it.
create view sciscape_private.publication_visibility as
select p.id,
       p.key_x,
       p.accepted_at,
       case
         when exists (select 1 from sciscape_private.active_blocks b
                       where b.target_type = 'publication' and b.target_value = p.id) then 'publication'
         when exists (select 1 from sciscape_private.blocked_signing_keys k where k.key_x = p.key_x) then 'key'
       end as blocked_by
  from sciscape_private.publications p;

create view sciscape_private.visible_publications as
select v.id, v.key_x, v.accepted_at
  from sciscape_private.publication_visibility v
 where v.blocked_by is null;

create view sciscape_private.visible_catalog as
select v.id, v.key_x, v.accepted_at
  from sciscape_private.visible_publications v
 where v.accepted_at is not null;

-- Locations that public lookup may return: not blocked, not known missing/invalid.
create view sciscape_private.permitted_locations as
select l.*
  from sciscape_private.locations l
 where l.status in ('ok', 'unreachable')
   and not exists (
     select 1 from sciscape_private.active_blocks b
      where (b.target_type = 'source' and b.target_value = l.descriptor)
         or (b.target_type = 'source_host'
             and (b.target_value = l.host
                  or (left(b.target_value, 2) = '*.' and right(l.host, length(b.target_value) - 1) = substr(b.target_value, 2)))));

-- Helpers over the same views, for the submission flow.
create function sciscape_private.publication_id_blocked(p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = 'publication' and b.target_value = p_id)
$$;

create function sciscape_private.key_blocked(p_key_x text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.blocked_signing_keys k where k.key_x = p_key_x)
$$;

create function sciscape_private.account_blocked(p_type text, p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from sciscape_private.active_blocks b
     where (b.target_type = 'account' and b.target_value = p_type || ':' || p_id)
        or (b.target_type = 'domain_pattern' and p_type = 'domain'
            and right(p_id, length(b.target_value) - 1) = substr(b.target_value, 2)))
$$;

create function sciscape_private.source_blocked(p_descriptor text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with h as (select lower(substring(p_descriptor from '^https://([^/:?#]+)')) as host)
  select exists (
    select 1 from sciscape_private.active_blocks b, h
     where (b.target_type = 'source' and b.target_value = p_descriptor)
        or (b.target_type = 'source_host'
            and (b.target_value = h.host
                 or (left(b.target_value, 2) = '*.' and right(h.host, length(b.target_value) - 1) = substr(b.target_value, 2)))))
$$;

create function sciscape_private.requester_blocked(p_ip inet)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = 'requester' and b.target_value::cidr >>= p_ip)
$$;

-- Contract: submission step 1/3 pre-checks before any network verification.
-- Every argument is optional; supply what is known at the call site.
create function sciscape_private.check_request_blocks(
  p_id text default null,
  p_requester_ip inet default null,
  p_descriptors text[] default '{}',
  p_account jsonb default null,
  p_key_x text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_allowed text[];
begin
  if p_requester_ip is not null and sciscape_private.requester_blocked(p_requester_ip) then
    return sciscape_private.api_error(403, 'policy_refused', 'Requests from this address are blocked', false, 'requester_blocked');
  end if;
  if p_id is not null and sciscape_private.publication_id_blocked(p_id) then
    return sciscape_private.api_error(403, 'policy_refused', 'Publication is blocked', false, 'publication_blocked');
  end if;
  if p_account is not null and sciscape_private.account_blocked(p_account ->> 'type', p_account ->> 'id') then
    return sciscape_private.api_error(403, 'policy_refused', 'Account is blocked', false, 'account_blocked');
  end if;
  if p_key_x is not null and sciscape_private.key_blocked(p_key_x) then
    return sciscape_private.api_error(403, 'policy_refused', 'Signing key is blocked', false, 'key_blocked');
  end if;
  select coalesce(array_agg(d order by o), '{}') into v_allowed
    from unnest(coalesce(p_descriptors, '{}')) with ordinality as u(d, o)
   where not sciscape_private.source_blocked(d);
  if cardinality(coalesce(p_descriptors, '{}')) > 0 and cardinality(v_allowed) = 0 then
    return sciscape_private.api_error(403, 'policy_refused', 'Submitted locations are blocked', false, 'source_blocked');
  end if;
  return jsonb_build_object('ok', true, 'allowed_descriptors', to_jsonb(v_allowed));
end
$$;

-- Normalize and validate an operator block target.
create function sciscape_private.normalize_block_target(p_type text, p_value text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(p_value);
  v_type text;
  v_id text;
begin
  case p_type
    when 'publication' then
      v := lower(v);
      if v !~ '^[0-9a-f]{64}$' then raise exception using errcode = '22023', message = 'invalid publication id'; end if;
    when 'key' then
      if v !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' then raise exception using errcode = '22023', message = 'invalid key x'; end if;
    when 'account' then
      v_type := split_part(v, ':', 1);
      v_id := substr(v, length(v_type) + 2);
      if v_type !~ '^[a-z][a-z0-9-]{0,31}$' or v_id = '' or position(':' in v) = 0 then
        raise exception using errcode = '22023', message = 'account target must be <type>:<id>';
      end if;
      if v_type in ('domain', 'github') then v_id := lower(v_id); end if;
      if v_type = 'domain' and not sciscape_private.is_domain_identifier(v_id) then
        raise exception using errcode = '22023', message = 'invalid domain identifier';
      end if;
      v := v_type || ':' || v_id;
    when 'domain_pattern' then
      v := lower(v);
      if left(v, 2) <> '*.' or not sciscape_private.is_domain_identifier(substr(v, 3)) then
        raise exception using errcode = '22023', message = 'domain pattern must be *.<domain>';
      end if;
    when 'source' then
      if v !~ '^https://[^/?#@\s]+(/[^\s]*)?$' then raise exception using errcode = '22023', message = 'invalid descriptor URL'; end if;
    when 'source_host' then
      v := lower(v);
      if not sciscape_private.is_domain_identifier(case when left(v, 2) = '*.' then substr(v, 3) else v end) then
        raise exception using errcode = '22023', message = 'invalid source host';
      end if;
    when 'requester' then
      v := (v::cidr)::text;
    else
      raise exception using errcode = '22023', message = 'unknown block target type';
  end case;
  return v;
end
$$;

-- Operator contract: create or clear a block. Records only state changes.
create function sciscape_private.set_block(
  p_action text,
  p_target_type text,
  p_target_value text,
  p_reason text,
  p_operator text default session_user
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := sciscape_private.normalize_block_target(p_target_type, p_target_value);
  v_active boolean;
  v_id bigint;
begin
  if p_action not in ('block', 'clear') then
    raise exception using errcode = '22023', message = 'action must be block or clear';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('block:' || p_target_type || ':' || v_value, 0));
  select exists (select 1 from sciscape_private.active_blocks b
                  where b.target_type = p_target_type and b.target_value = v_value) into v_active;
  if (p_action = 'block') = v_active then
    return jsonb_build_object('ok', true, 'changed', false, 'target_type', p_target_type, 'target_value', v_value,
                              'active', v_active);
  end if;
  insert into sciscape_private.block_events (target_type, target_value, action, reason, operator)
  values (p_target_type, v_value, p_action, p_reason, p_operator)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'changed', true, 'event_id', v_id, 'target_type', p_target_type,
                            'target_value', v_value, 'active', p_action = 'block');
end
$$;

create function sciscape_private.block(p_target_type text, p_target_value text, p_reason text, p_operator text default session_user)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select sciscape_private.set_block('block', p_target_type, p_target_value, p_reason, p_operator)
$$;

create function sciscape_private.clear_block(p_target_type text, p_target_value text, p_reason text, p_operator text default session_user)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select sciscape_private.set_block('clear', p_target_type, p_target_value, p_reason, p_operator)
$$;

create table sciscape_private.reports (
  id uuid primary key default gen_random_uuid(),
  publication_id text collate "C" not null references sciscape_private.publications (id),
  kind text not null,
  descriptor text,
  reason text not null,
  review_state text not null default 'open',
  decision text,
  operator text,
  report_count integer not null default 1,
  created_at timestamptz not null default now(),
  last_reported_at timestamptz not null default now(),
  reviewed_at timestamptz,
  constraint reports_location foreign key (publication_id, descriptor)
    references sciscape_private.locations (publication_id, descriptor),
  constraint reports_kind check (kind in ('mirror_failure', 'content')),
  constraint reports_descriptor check ((kind = 'mirror_failure') = (descriptor is not null)),
  constraint reports_reason check (
    length(btrim(reason)) between 1 and 2000
    and (kind <> 'mirror_failure' or reason ~ '^[a-z][a-z0-9_]{0,63}$')
  ),
  constraint reports_review_state check (review_state in ('open', 'reviewing', 'resolved', 'dismissed')),
  constraint reports_decision check (decision is null or length(decision) <= 2000)
);
comment on table sciscape_private.reports is
  'Mirror-failure and content reports. Identical open reports are combined (report_count).';

create unique index reports_open_dedup on sciscape_private.reports
  (publication_id, kind, coalesce(descriptor, ''), reason)
  where review_state in ('open', 'reviewing');

-- Contract: durably record a report (POST /api/submit/report). The caller
-- applies rate limits first (rate_limit_take). Returns 202 with report_id.
create function sciscape_private.record_report(
  p_id text,
  p_kind text,
  p_descriptor text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  if p_kind not in ('mirror_failure', 'content') then
    raise exception using errcode = '22023', message = 'invalid report kind';
  end if;
  if not exists (select 1 from sciscape_private.publications p where p.id = p_id) then
    return sciscape_private.api_error(404, 'not_found', 'Publication is not registered', false);
  end if;
  if p_kind = 'mirror_failure' and not exists (
       select 1 from sciscape_private.locations l where l.publication_id = p_id and l.descriptor = p_descriptor) then
    return sciscape_private.api_error(404, 'not_found', 'Descriptor is not registered for this publication', false);
  end if;
  if p_kind = 'content' and p_descriptor is not null then
    raise exception using errcode = '22023', message = 'content reports take no descriptor';
  end if;

  insert into sciscape_private.reports as r (publication_id, kind, descriptor, reason)
  values (p_id, p_kind, p_descriptor, btrim(p_reason))
  on conflict (publication_id, kind, coalesce(descriptor, ''), reason) where review_state in ('open', 'reviewing')
  do update set report_count = r.report_count + 1, last_reported_at = now()
  returning r.id, (r.xmax = 0) as created into v_row;

  if p_kind = 'mirror_failure' then
    update sciscape_private.locations l
       set browser_report_at = now(), browser_report_reason = btrim(p_reason)
     where l.publication_id = p_id and l.descriptor = p_descriptor;
    -- A report alone never disables a mirror; it schedules a server recheck.
    perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || p_id || ':' || p_descriptor,
      jsonb_build_object('publication_id', p_id, 'descriptor', p_descriptor), true);
  end if;

  return jsonb_build_object('ok', true, 'http_status', 202, 'report_id', v_row.id, 'combined', not v_row.created);
end
$$;

-- Operator contract: update a report's review state.
create function sciscape_private.review_report(
  p_report_id uuid,
  p_review_state text,
  p_decision text default null,
  p_operator text default session_user
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.reports r
     set review_state = p_review_state,
         decision = coalesce(p_decision, r.decision),
         operator = p_operator,
         reviewed_at = now()
   where r.id = p_report_id;
  if not found then
    return sciscape_private.api_error(404, 'not_found', 'Report not found', false);
  end if;
  return jsonb_build_object('ok', true, 'report_id', p_report_id, 'review_state', p_review_state);
end
$$;

-- ====================================================================
-- Source: supabase/schemas/60_jobs.sql
-- ====================================================================

-- Jobs: durable work items, verification locks, and rate limits.

create table sciscape_private.jobs (
  id bigint generated always as identity primary key,
  kind text not null,
  work_key text not null,
  input jsonb not null default '{}'::jsonb,
  state text not null default 'pending',
  attempts integer not null default 0,
  max_attempts integer not null,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint jobs_work_key unique (work_key),
  constraint jobs_kind check (kind in ('timestamp', 'source_recheck')),
  constraint jobs_state check (state in ('pending', 'running', 'succeeded', 'dead')),
  constraint jobs_attempts check (attempts >= 0 and max_attempts >= 1),
  constraint jobs_lease check ((state = 'running') = (lease_token is not null)),
  constraint jobs_last_error check (last_error is null or length(last_error) <= 2000)
);
comment on table sciscape_private.jobs is
  'Durable work items. work_key is unique; timestamp jobs commit in the admission transaction.';

create index jobs_due on sciscape_private.jobs (kind, next_attempt_at) where state in ('pending', 'running');

-- Contract: enqueue idempotently. p_rearm resets a finished job to pending
-- (used for rechecks); without it an existing job of any state is kept.
create function sciscape_private.enqueue_job(
  p_kind text,
  p_work_key text,
  p_input jsonb default '{}'::jsonb,
  p_rearm boolean default false,
  p_run_at timestamptz default now()
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  v_max integer := coalesce((sciscape_private.setting('jobs') #>> array['max_attempts', p_kind])::integer, 10);
begin
  insert into sciscape_private.jobs as j (kind, work_key, input, max_attempts, next_attempt_at)
  values (p_kind, p_work_key, coalesce(p_input, '{}'::jsonb), v_max, p_run_at)
  on conflict (work_key) do update
     set state = 'pending', attempts = 0, input = excluded.input, next_attempt_at = excluded.next_attempt_at,
         last_error = null, result = null, completed_at = null, updated_at = now()
   where p_rearm and j.state in ('succeeded', 'dead')
  returning j.id into v_id;
  if v_id is null then
    select j.id into v_id from sciscape_private.jobs j where j.work_key = p_work_key;
  end if;
  return v_id;
end
$$;

-- Contract: claim due jobs with FOR UPDATE SKIP LOCKED. Expired leases are
-- reclaimed. Each claim counts one attempt.
create function sciscape_private.claim_jobs(
  p_kind text,
  p_limit integer default 1,
  p_lease_seconds integer default 120
)
returns table (id bigint, work_key text, input jsonb, attempts integer, lease_token uuid, lease_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_limit not between 1 and 100 or p_lease_seconds not between 5 and 3600 then
    raise exception using errcode = '22023', message = 'invalid claim limit or lease';
  end if;
  -- Jobs whose lease expired after the final attempt are dead.
  update sciscape_private.jobs j
     set state = 'dead', lease_token = null, lease_expires_at = null,
         last_error = coalesce(j.last_error, 'lease expired'), updated_at = v_now
   where j.kind = p_kind and j.state = 'running' and j.lease_expires_at <= v_now and j.attempts >= j.max_attempts;

  return query
  with due as (
    select j.id
      from sciscape_private.jobs j
     where j.kind = p_kind
       and ((j.state = 'pending' and j.next_attempt_at <= v_now)
            or (j.state = 'running' and j.lease_expires_at <= v_now))
     order by j.next_attempt_at, j.id
     limit p_limit
     for update skip locked
  )
  update sciscape_private.jobs j
     set state = 'running',
         attempts = j.attempts + 1,
         lease_token = gen_random_uuid(),
         lease_expires_at = v_now + make_interval(secs => p_lease_seconds),
         updated_at = v_now
    from due
   where j.id = due.id
  returning j.id, j.work_key, j.input, j.attempts, j.lease_token, j.lease_expires_at;
end
$$;

-- Contract: finish a claimed job. False when the lease was lost.
create function sciscape_private.complete_job(p_id bigint, p_lease_token uuid, p_result jsonb default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.jobs j
     set state = 'succeeded', result = p_result, lease_token = null, lease_expires_at = null,
         completed_at = clock_timestamp(), updated_at = clock_timestamp()
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running';
  return found;
end
$$;

-- Contract: record a failed attempt. Retryable failures back off exponentially
-- (settings.jobs) unless p_retry_after_seconds is given; the job becomes dead
-- after max_attempts or a permanent failure. Returns the new state, or null
-- when the lease was lost.
create function sciscape_private.fail_job(
  p_id bigint,
  p_lease_token uuid,
  p_error text,
  p_retryable boolean default true,
  p_retry_after_seconds integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job sciscape_private.jobs%rowtype;
  v_cfg jsonb := sciscape_private.setting('jobs');
  v_base numeric := coalesce((v_cfg ->> 'backoff_base_seconds')::numeric, 30);
  v_cap numeric := coalesce((v_cfg ->> 'backoff_max_seconds')::numeric, 21600);
  v_delay numeric;
  v_state text;
begin
  select * into v_job from sciscape_private.jobs j
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running'
   for update;
  if not found then
    return null;
  end if;
  v_delay := coalesce(p_retry_after_seconds::numeric, least(v_base * power(2::numeric, greatest(v_job.attempts - 1, 0)), v_cap));
  v_state := case when p_retryable and v_job.attempts < v_job.max_attempts then 'pending' else 'dead' end;
  update sciscape_private.jobs j
     set state = v_state,
         last_error = left(p_error, 2000),
         next_attempt_at = case when v_state = 'pending' then clock_timestamp() + make_interval(secs => v_delay::double precision) else j.next_attempt_at end,
         lease_token = null, lease_expires_at = null,
         completed_at = case when v_state = 'dead' then clock_timestamp() end,
         updated_at = clock_timestamp()
   where j.id = p_id
  returning j.next_attempt_at into v_job.next_attempt_at;
  return jsonb_build_object('state', v_state, 'attempts', v_job.attempts, 'next_attempt_at',
                            case when v_state = 'pending' then v_job.next_attempt_at end);
end
$$;

-- Contract: return a claimed job unprocessed (for example, TSA pacing denied
-- the request). The attempt is not counted.
create function sciscape_private.release_job(p_id bigint, p_lease_token uuid, p_delay_seconds numeric default 1)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update sciscape_private.jobs j
     set state = 'pending', attempts = greatest(j.attempts - 1, 0),
         next_attempt_at = clock_timestamp() + make_interval(secs => p_delay_seconds::double precision),
         lease_token = null, lease_expires_at = null, updated_at = clock_timestamp()
   where j.id = p_id and j.lease_token = p_lease_token and j.state = 'running';
  return found;
end
$$;

-- Contract: enqueue rechecks for registered locations not checked since p_older_than.
create function sciscape_private.schedule_source_rechecks(p_older_than interval default '7 days', p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_loc record;
begin
  for v_loc in
    select l.publication_id, l.descriptor
      from sciscape_private.locations l
     where l.last_checked_at < now() - p_older_than
     order by l.last_checked_at
     limit p_limit
  loop
    perform sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || v_loc.publication_id || ':' || v_loc.descriptor,
      jsonb_build_object('publication_id', v_loc.publication_id, 'descriptor', v_loc.descriptor), true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end
$$;

create table sciscape_private.verification_locks (
  publication_id text collate "C" primary key,
  owner_token uuid not null,
  acquired_at timestamptz not null,
  expires_at timestamptz not null,
  constraint verification_locks_id check (publication_id ~ '^[0-9a-f]{64}$')
);
comment on table sciscape_private.verification_locks is
  'One verifier per publication ID. Transient; excluded from backups and checkpoints.';

-- Contract: acquire the per-publication verification lock. An expired lock is
-- taken over. When occupied, returns retry_after_seconds for the 429 response.
create function sciscape_private.acquire_verification_lock(p_id text, p_ttl_seconds integer default null)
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
    return jsonb_build_object('acquired', false,
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now))))::integer);
  end if;
  return jsonb_build_object('acquired', true, 'owner_token', v_row.owner_token, 'expires_at', v_row.expires_at);
end
$$;

-- Contract: release the lock if still owned.
create function sciscape_private.release_verification_lock(p_id text, p_owner_token uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from sciscape_private.verification_locks l where l.publication_id = p_id and l.owner_token = p_owner_token;
  return found;
end
$$;

-- Generic cell rate algorithm state. Unlogged: limits reset after a crash,
-- which only relaxes limits briefly.
create unlogged table sciscape_private.rate_limits (
  bucket text primary key,
  tat timestamptz not null,
  constraint rate_limits_bucket check (length(bucket) between 1 and 200)
);
comment on table sciscape_private.rate_limits is
  'Theoretical arrival time per bucket (GCRA). Buckets: submit:<ip>, report:<ip>, tsa:<host>. Transient; not backed up.';

-- Contract: take one token from a bucket. p_interval_ms is the emission
-- interval; p_burst requests may arrive together. With burst 1 consecutive
-- allowed requests are at least p_interval_ms apart (FreeTSA: 1 req/s).
create function sciscape_private.rate_limit_take(p_bucket text, p_interval_ms integer, p_burst integer default 1)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_t interval := make_interval(secs => p_interval_ms / 1000.0);
  v_tau interval := make_interval(secs => p_interval_ms * (p_burst - 1) / 1000.0);
  v_tat timestamptz;
begin
  if p_interval_ms < 1 or p_burst < 1 then
    raise exception using errcode = '22023', message = 'invalid rate limit';
  end if;
  insert into sciscape_private.rate_limits as r (bucket, tat)
  values (p_bucket, v_now + v_t)
  on conflict (bucket) do update
     set tat = greatest(r.tat, v_now) + v_t
   where greatest(r.tat, v_now) - v_now <= v_tau
  returning r.tat into v_tat;
  if v_tat is not null then
    return jsonb_build_object('allowed', true, 'retry_after_ms', 0);
  end if;
  select r.tat into v_tat from sciscape_private.rate_limits r where r.bucket = p_bucket;
  return jsonb_build_object('allowed', false,
    'retry_after_ms', greatest(1, ceil(extract(epoch from (v_tat - v_tau - v_now)) * 1000))::integer);
end
$$;

-- Contract: drop idle buckets (call from a scheduled job).
create function sciscape_private.rate_limit_prune(p_idle interval default '1 hour')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from sciscape_private.rate_limits r where r.tat < clock_timestamp() - p_idle;
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- ====================================================================
-- Source: supabase/schemas/70_catalog.sql
-- ====================================================================

-- Catalog: public read-only views (sciscape_catalog_v1), read-side lookup
-- functions, and the Worker lookup API (sciscape_worker_v1).
--
-- Views run with their owner's privileges and read private tables only through
-- the visibility views in 50_moderation.sql. They call no non-builtin
-- functions, so the anon role needs only SELECT on the views themselves.

create view sciscape_catalog_v1.publications with (security_barrier = true) as
select p.id,
       k.public_key,
       p.metadata ->> 'title' as title,
       p.metadata ->> 'abstract' as abstract,
       coalesce(p.metadata -> 'categories', '[]'::jsonb) as categories,
       coalesce(p.metadata -> 'keywords', '[]'::jsonb) as keywords,
       coalesce(p.metadata -> 'display', '[]'::jsonb) as display,
       p.accepted_at,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.admission_claims ac
                   join sciscape_private.account_claims c on c.id = ac.claim_id
                  where ac.publication_id = p.id), '[]'::jsonb) as admission_accounts,
       coalesce((select jsonb_agg(distinct jsonb_build_object('type', c.account_type, 'id', c.account_id))
                   from sciscape_private.current_account_claims c
                  where c.key_x = p.key_x), '[]'::jsonb) as current_accounts,
       (select max(c.checked_at) from sciscape_private.account_claims c where c.key_x = p.key_x) as association_checked_at,
       exists (select 1 from sciscape_private.revocations r where r.key_x = p.key_x) as revoked,
       coalesce((select jsonb_agg(l.descriptor order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as descriptors,
       coalesce((select jsonb_agg(jsonb_build_object('descriptor', l.descriptor, 'status', l.status,
                                                     'checked_at', l.last_checked_at) order by l.descriptor)
                   from sciscape_private.permitted_locations l
                  where l.publication_id = p.id), '[]'::jsonb) as source_status,
       p.search_text,
       cc.citing_publications,
       cc.citing_publications_24h,
       cc.citing_publications_48h,
       cc.citing_publications_7d
  from sciscape_private.publications p
  join sciscape_private.visible_catalog v on v.id = p.id
  join sciscape_private.signing_keys k on k.x = p.key_x
  cross join lateral (
    select count(distinct c.source_id) as citing_publications,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '24 hours') as citing_publications_24h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '48 hours') as citing_publications_48h,
           count(distinct c.source_id) filter (where s.accepted_at >= now() - interval '7 days') as citing_publications_7d
      from sciscape_private.citations c
      join sciscape_private.visible_catalog s on s.id = c.source_id
     where c.target_key = 'sci:sha256:' || p.id
  ) cc;

comment on view sciscape_catalog_v1.publications is
  'Public catalog entries: admitted, not blocked. Keyset order: accepted_at desc, id desc.';
comment on column sciscape_catalog_v1.publications.id is 'Publication digest (SCI protocol 8.1.1).';
comment on column sciscape_catalog_v1.publications.public_key is 'Signer public JWK from the verified manifest.';
comment on column sciscape_catalog_v1.publications.accepted_at is 'First catalog admission time.';
comment on column sciscape_catalog_v1.publications.admission_accounts is 'Distinct account objects verified at admission.';
comment on column sciscape_catalog_v1.publications.current_accounts is 'Distinct account objects currently verified (SCI protocol 6.6).';
comment on column sciscape_catalog_v1.publications.revoked is 'Known verified key revocation. false means none known, not proof of none.';
comment on column sciscape_catalog_v1.publications.search_text is 'simple-config tsvector of title, keywords, abstract. Use plfts(simple).';
comment on column sciscape_catalog_v1.publications.citing_publications is 'Distinct public catalog publications citing this one.';

create view sciscape_catalog_v1.citations with (security_barrier = true) as
select c.source_id, c.position, c.target, c.relations, c.reason, c.target_key
  from sciscape_private.citations c
  join sciscape_private.visible_catalog v on v.id = c.source_id;

comment on view sciscape_catalog_v1.citations is
  'Citations of public catalog entries, fields unchanged from SCI protocol 4.4, plus source_id, zero-based position, target_key.';

create view sciscape_catalog_v1.citation_counts with (security_barrier = true) as
select c.target_key, count(distinct c.source_id) as count, now() as refreshed_at
  from sciscape_private.citations c
  join sciscape_private.visible_catalog v on v.id = c.source_id
 group by c.target_key;

comment on view sciscape_catalog_v1.citation_counts is
  'Distinct public citing publications per target_key. Computed on read; refreshed_at is the query time.';

create view sciscape_catalog_v1.totals with (security_barrier = true) as
select (select count(*) from sciscape_private.visible_catalog) as publications,
       (select count(*) from (select distinct c.source_id, c.target_key
                                from sciscape_private.citations c
                                join sciscape_private.visible_catalog v on v.id = c.source_id) d) as citations,
       now() as updated_at;

comment on view sciscape_catalog_v1.totals is
  'One row: public catalog entries and distinct (source_id, target_key) citation pairs.';

-- Catalog views are read-only. These triggers make PostgreSQL check write
-- privileges (which no API role has) before anything else, so writes fail with
-- permission denied (PostgREST 401/403) instead of a rewrite error (500).
create function sciscape_private.catalog_read_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'catalog views are read-only';
end
$$;

create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.publications
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.citations
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.citation_counts
  for each row execute function sciscape_private.catalog_read_only();
create trigger read_only instead of insert or update or delete on sciscape_catalog_v1.totals
  for each row execute function sciscape_private.catalog_read_only();

-- Read-side lookups (private implementations; Worker wrappers below).

-- GET /api/publications/{id}/sources (SCI protocol 8.1.1).
create function sciscape_private.lookup_sources(p_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('descriptors', coalesce(
    (select jsonb_agg(l.descriptor order by l.verified_at desc, l.descriptor)
       from sciscape_private.visible_publications v
       join sciscape_private.permitted_locations l on l.publication_id = v.id
      where v.id = p_id), '[]'::jsonb))
$$;

-- GET /p/{id} and reader block checks: catalog, lookup_only, unknown, blocked.
-- A blocked ID is "blocked" even when it was never registered.
create function sciscape_private.publication_page_state(p_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v sciscape_private.publication_visibility%rowtype;
begin
  if p_id is null or p_id !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;
  if sciscape_private.publication_id_blocked(p_id) then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  end if;
  select * into v from sciscape_private.publication_visibility pv where pv.id = p_id;
  if not found then
    return jsonb_build_object('id', p_id, 'state', 'unknown');
  elsif v.blocked_by is not null then
    return jsonb_build_object('id', p_id, 'state', 'blocked');
  elsif v.accepted_at is not null then
    return jsonb_build_object('id', p_id, 'state', 'catalog', 'accepted_at', v.accepted_at);
  end if;
  return jsonb_build_object('id', p_id, 'state', 'lookup_only');
end
$$;

-- GET /p/{prefix}: at most 20 matches in hash order, plus has_more.
create function sciscape_private.prefix_lookup(p_prefix text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rows jsonb;
  v_count integer;
begin
  if p_prefix is null or p_prefix !~ '^[0-9a-f]{12,63}$' then
    raise exception using errcode = '22023', message = 'prefix must be 12-63 lowercase hex characters';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id,
           'state', case when m.accepted_at is null then 'lookup_only' else 'catalog' end,
           'title', m.title) order by m.id), '[]'::jsonb),
         count(*)
    into v_rows, v_count
    from (select v.id, v.accepted_at, p.metadata ->> 'title' as title
            from sciscape_private.visible_publications v
            join sciscape_private.publications p on p.id = v.id
           where v.id >= p_prefix and v.id < p_prefix || 'g'
           order by v.id
           limit 21) m;
  if v_count > 20 then
    v_rows := v_rows - 20;
  end if;
  return jsonb_build_object('matches', v_rows, 'has_more', v_count > 20);
end
$$;

-- GET /api/publications/{id}/timestamps (SCI protocol 8.1.3). Null means 404.
create function sciscape_private.timestamp_file(p_id text)
returns bytea
language sql
stable
security definer
set search_path = ''
as $$
  select string_agg(t.proof, ''::bytea order by t.gen_time, t.id)
    from sciscape_private.visible_catalog v
    join sciscape_private.publications p on p.id = v.id
    join sciscape_private.timestamp_proofs t on t.signature_sha256 = sha256(p.signature)
   where v.id = p_id
$$;

-- Sitemap shards: public catalog entries ordered by (accepted_at, id).
create function sciscape_private.sitemap_shards(p_shard_size integer default 50000)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('part', s.part, 'count', s.n, 'lastmod', s.lastmod) order by s.part), '[]'::jsonb)
    from (select (r.rn - 1) / p_shard_size as part, count(*) as n, max(r.accepted_at) as lastmod
            from (select v.accepted_at, row_number() over (order by v.accepted_at, v.id) as rn
                    from sciscape_private.visible_catalog v) r
           group by 1) s
$$;

create function sciscape_private.sitemap_entries(p_part integer, p_shard_size integer default 50000)
returns table (id text, accepted_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select v.id::text, v.accepted_at
    from sciscape_private.visible_catalog v
   order by v.accepted_at, v.id
  offset greatest(p_part, 0)::bigint * p_shard_size
   limit p_shard_size
$$;

-- Cache validation: change markers the Worker compares before serving cached
-- pages, sitemaps, or citation previews.
create function sciscape_private.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'moderation_event_id', coalesce((select max(b.id) from sciscape_private.block_events b), 0),
    'latest_admission_at', (select max(p.accepted_at) from sciscape_private.publications p),
    'latest_revocation_at', (select max(r.verified_at) from sciscape_private.revocations r),
    'latest_claim_check_at', (select max(c.checked_at) from sciscape_private.account_claims c))
$$;

-- Worker API (sciscape_worker_v1), exposed through PostgREST to anon.
-- Each function returns only information that a public route already serves.

create function sciscape_worker_v1.lookup_sources(id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.lookup_sources(id) $$;

create function sciscape_worker_v1.publication_page_state(id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.publication_page_state(id) $$;

create function sciscape_worker_v1.prefix_lookup(prefix text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.prefix_lookup(prefix) $$;

-- Base64 of the file bytes, or null for 404.
create function sciscape_worker_v1.revocation_file(x text, file text)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select translate(encode(sciscape_private.revocation_file(x, file), 'base64'), E'\n', '') $$;

-- Base64 of the concatenated timestamp file, or null for 404.
create function sciscape_worker_v1.timestamp_file(id text)
returns text
language sql
stable
security definer
set search_path = ''
as $$ select translate(encode(sciscape_private.timestamp_file(id), 'base64'), E'\n', '') $$;

create function sciscape_worker_v1.sitemap_shards()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.sitemap_shards(50000) $$;

create function sciscape_worker_v1.sitemap_entries(part integer)
returns table (id text, accepted_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$ select * from sciscape_private.sitemap_entries(part, 50000) $$;

create function sciscape_worker_v1.cache_versions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.cache_versions() $$;

-- ====================================================================
-- Source: supabase/schemas/90_access_grants.sql
-- ====================================================================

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

-- Worker lookup API.
grant usage on schema sciscape_worker_v1 to anon, authenticated, service_role;
grant execute on all functions in schema sciscape_worker_v1 to anon, authenticated, service_role;

-- Edge function contract (service_role).
grant usage on schema sciscape_private to service_role, sciscape_operator;
grant execute on function
  sciscape_private.setting(text),
  sciscape_private.acquire_verification_lock(text, integer),
  sciscape_private.release_verification_lock(text, uuid),
  sciscape_private.check_request_blocks(text, inet, text[], jsonb, text),
  sciscape_private.record_submission(uuid, text, bytea, bytea, bytea, text, jsonb, bigint[], bigint[], text[], inet),
  sciscape_private.location_check_reusable(text, text),
  sciscape_private.record_location_check(text, text, text, text, timestamptz),
  sciscape_private.record_account_claim(bytea, bytea, timestamptz),
  sciscape_private.record_account_check_failure(text, text, text, timestamptz),
  sciscape_private.reusable_account_claims(text),
  sciscape_private.record_revocation(bytea, bytea, timestamptz),
  sciscape_private.revocation_file(text, text),
  sciscape_private.publication_signature(text),
  sciscape_private.record_timestamp_proof(bytea, bytea, timestamptz, text, text, jsonb),
  sciscape_private.timestamp_proof_count(bytea),
  sciscape_private.timestamp_file(text),
  sciscape_private.record_report(text, text, text, text),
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
  sciscape_private.rebuild_derived(),
  sciscape_private.publication_page_state(text),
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
