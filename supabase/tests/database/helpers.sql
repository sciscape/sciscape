-- Test helpers, loaded into each throwaway test database (never into migrations).
-- The database does not verify Ed25519 signatures, so tests use synthetic
-- 64-byte signatures with correctly hashed manifests and sci.json bytes.

create schema t;

create function t.assert(p_condition boolean, p_message text) returns void
language plpgsql as $$
begin
  if p_condition is distinct from true then
    raise exception 'ASSERTION FAILED: %', p_message;
  end if;
end $$;

create function t.eq(p_actual anyelement, p_expected anyelement, p_message text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'ASSERTION FAILED: % (expected %, got %)', p_message, p_expected, p_actual;
  end if;
end $$;

-- Canonical base64url x of a deterministic 32-byte key.
create function t.key_x(p_seed text) returns text
language sql immutable as $$
  select translate(rtrim(encode(sha256(convert_to('key:' || p_seed, 'UTF8')), 'base64'), '='), '+/', '-_')
$$;

create function t.jwk(p_seed text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('kty', 'OKP', 'crv', 'Ed25519', 'x', t.key_x(p_seed))
$$;

create function t.sig(p_seed text) returns bytea
language sql immutable as $$
  select sha256(convert_to('sig1:' || p_seed, 'UTF8')) || sha256(convert_to('sig2:' || p_seed, 'UTF8'))
$$;

create type t.pub as (id text, manifest bytea, signature bytea, sci_json bytea, key_x text);

-- Build a publication whose manifest hash is its id.
create function t.make_pub(p_seed text, p_key_seed text, p_meta jsonb default '{}'::jsonb) returns t.pub
language plpgsql immutable as $$
declare
  v_sci bytea;
  v_manifest bytea;
begin
  v_sci := convert_to((jsonb_build_object('title', 'Title ' || p_seed, 'abstract', 'Abstract ' || p_seed) || p_meta)::text, 'UTF8');
  v_manifest := convert_to(jsonb_build_object(
    'schema', 'sci-publication/0.1',
    'public_key', t.jwk(p_key_seed),
    'files', jsonb_build_object(
      'sci.json', jsonb_build_object('sha256', encode(sha256(v_sci), 'hex'), 'bytes', octet_length(v_sci)),
      'seed', jsonb_build_object('sha256', encode(sha256(convert_to(p_seed, 'UTF8')), 'hex'), 'bytes', 1)))::text, 'UTF8');
  return (encode(sha256(v_manifest), 'hex'), v_manifest, t.sig(p_seed), v_sci, t.key_x(p_key_seed))::t.pub;
end $$;

create function t.claim(p_key_seed text, p_type text, p_id text, p_expires timestamptz default now() + interval '30 days')
returns bytea language sql stable as $$
  select convert_to(jsonb_build_object(
    'schema', 'sci-key-claim/0.1',
    'public_key', t.jwk(p_key_seed),
    'account', jsonb_build_object('type', p_type, 'id', p_id),
    'expires', to_char(p_expires at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))::text, 'UTF8')
$$;

create function t.revocation(p_key_seed text) returns bytea
language sql immutable as $$
  select convert_to(jsonb_build_object('schema', 'sci-key-revocation/0.1', 'public_key', t.jwk(p_key_seed))::text, 'UTF8')
$$;

-- Record a verified claim; returns claim id (raises on refusal).
create function t.add_claim(p_key_seed text, p_type text, p_id text, p_expires timestamptz default now() + interval '30 days')
returns bigint language plpgsql as $$
declare
  claim bytea := t.claim(p_key_seed, p_type, p_id, p_expires);
  sig bytea := t.sig(p_key_seed || p_type || p_id);
  r jsonb;
begin
  if p_type in ('github', 'huggingface') then
    r := sciscape_private.record_provider_claim(claim, sig, now());
  else
    r := sciscape_private.record_account_claim(claim, sig);
  end if;
  if not (r ->> 'ok')::boolean then
    raise exception 'claim refused: %', r;
  end if;
  return (r ->> 'claim_id')::bigint;
end $$;

-- Full submission: lock, record, release. p_qualifying defaults to all claims.
create function t.submit(
  p_pub t.pub,
  p_descriptors text[] default array['https://archive.example/.well-known/sci/archive.json'],
  p_claims bigint[] default '{}',
  p_qualifying bigint[] default null,
  p_target_keys text[] default '{}',
  p_ip inet default null,
  p_status text default 'ok'
) returns jsonb language plpgsql as $$
declare
  v_lock jsonb := sciscape_private.acquire_verification_lock(p_pub.id, 60);
  v_result jsonb;
begin
  if not (v_lock ->> 'acquired')::boolean then
    raise exception 'lock not acquired: %', v_lock;
  end if;
  v_result := sciscape_private.record_submission(
    (v_lock ->> 'owner_token')::uuid, p_pub.id, p_pub.manifest, p_pub.signature, p_pub.sci_json,
    '2026-11-07',
    (select jsonb_agg(jsonb_build_object('descriptor', d, 'status', p_status)) from unnest(p_descriptors) d),
    p_claims, coalesce(p_qualifying, p_claims), p_target_keys, p_ip);
  perform sciscape_private.release_verification_lock(p_pub.id, (v_lock ->> 'owner_token')::uuid);
  return v_result;
end $$;

-- Admit a publication with a fresh qualifying domain claim for its key.
create function t.admit(p_seed text, p_key_seed text, p_meta jsonb default '{}'::jsonb,
                        p_domain text default 'lab.example', p_target_keys text[] default '{}')
returns t.pub language plpgsql as $$
declare
  v_pub t.pub := t.make_pub(p_seed, p_key_seed, p_meta);
  v_claim bigint := t.add_claim(p_key_seed, 'domain', p_domain);
  v_result jsonb := t.submit(v_pub, p_claims => array[v_claim], p_target_keys => p_target_keys);
begin
  if v_result ->> 'status' is distinct from 'accepted' then
    raise exception 'admission failed: %', v_result;
  end if;
  return v_pub;
end $$;

-- Backdate an admission (test-only; bypasses the immutability trigger).
create function t.backdate(p_id text, p_accepted_at timestamptz) returns void
language plpgsql as $$
begin
  alter table sciscape_private.publications disable trigger publications_admission_immutable;
  update sciscape_private.publications set accepted_at = p_accepted_at where id = p_id;
  alter table sciscape_private.publications enable trigger publications_admission_immutable;
end $$;

-- Run a statement as a role; true if it fails with insufficient_privilege.
create function t.denied(p_role text, p_sql text) returns boolean
language plpgsql as $$
begin
  execute format('set role %I', p_role);
  begin
    execute p_sql;
  exception when insufficient_privilege then
    reset role;
    return true;
  end;
  reset role;
  return false;
end $$;

grant usage on schema t to public;

-- Age the snapshot instead of sleeping five minutes in tests.
create function t.refresh_totals() returns boolean language plpgsql as $$
begin
  update sciscape_private.catalog_totals_cache set updated_at = null;
  return sciscape_private.refresh_catalog_totals();
end
$$;
