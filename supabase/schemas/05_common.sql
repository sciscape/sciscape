-- Common: service settings and shared helpers used by every subject.

create table sciscape_private.settings (
  key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);
comment on table sciscape_private.settings is
  'Operator-tunable service policy. Edge functions read it with sciscape_private.setting(key).';

insert into sciscape_private.settings (key, value) values
  ('policy_version', '"2026-11-24"'),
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
  ('submissions', '{"min_request_interval_ms": 1000, "verification_lock_seconds": 180, "verification_lease_seconds": 5}'),
  ('reports', '{"min_request_interval_ms": 10000}'),
  ('campaign_scope', '{"max_charters": 500}'),
  ('onboarding_campaign', '{"id": "7ef3d5e0d8a4339e1a9dd1941c71a4d0adccfd44d20044c0f1a23e334e7b141e"}')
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
