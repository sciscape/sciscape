-- Keep the Site descriptor and its qualifying claim bound through admission.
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
