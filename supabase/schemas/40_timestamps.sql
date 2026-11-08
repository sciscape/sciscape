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
