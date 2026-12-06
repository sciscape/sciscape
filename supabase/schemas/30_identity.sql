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
  provider_checked_at timestamptz,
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
create index account_claims_checked_at on sciscape_private.account_claims (checked_at desc);
create index account_claims_invalidated_at on sciscape_private.account_claims (invalidated_at desc) where invalidated_at is not null;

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
  p_checked_at timestamptz default now(),
  p_proven_at timestamptz default null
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
  -- Coordinate visibility before taking row locks or reading block state.
  perform pg_advisory_xact_lock_shared(hashtextextended('sciscape:citation_edges', 0));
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

  if v_expires <= least(now(), p_proven_at) then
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

-- The current verifier also checks the canonical owner of provider claim repositories.
create function sciscape_private.record_provider_claim(
  p_claim bytea, p_signature bytea, p_checked_at timestamptz, p_proven_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb := sciscape_private.record_account_claim(p_claim, p_signature, p_checked_at, p_proven_at);
begin
  if (result ->> 'ok')::boolean then
    update sciscape_private.account_claims set provider_checked_at = greatest(provider_checked_at, p_checked_at)
     where id = (result ->> 'claim_id')::bigint and account_type in ('github', 'huggingface');
  end if;
  return result;
end $$;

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
           'checked_at', case when c.account_type in ('github', 'huggingface')
                              then coalesce(c.provider_checked_at, 'epoch'::timestamptz) else c.checked_at end) order by c.id), '[]'::jsonb)
    from sciscape_private.current_account_claims c
   where c.key_x = p_key_x
$$;
