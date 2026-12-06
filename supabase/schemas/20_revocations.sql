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
create index revocations_verified_at on sciscape_private.revocations (verified_at desc);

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
