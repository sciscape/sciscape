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
create index locations_last_checked_at on sciscape_private.locations (last_checked_at);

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
     -- Recheck the Edge Function's Site evidence after filtering blocked and unavailable locations.
     and (
       c.account_type <> 'domain'
       or c.account_id !~ '^sci\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.chatgpt\.site$'
       or exists (
         select 1 from jsonb_array_elements(v_passing) location
          where not (location ->> 'reused')::boolean
            and substring(lower(location ->> 'descriptor') from '^https://([a-z0-9.-]+)(?::443)?(?:/|$)') = c.account_id
       )
     )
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

-- Contract: return the reusable locations for a single submission.
create function sciscape_private.reusable_locations(p_id text, p_descriptors text[])
returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(l.descriptor order by l.descriptor), '{}'::text[])
    from sciscape_private.locations l
   where l.publication_id = p_id and l.descriptor = any(p_descriptors) and l.status = 'ok'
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
