-- Optional, separately signed supporting findings for one immutable rating.
create table sciscape_private.rating_details (
  rating_id text collate "C" primary key references sciscape_private.rating_events(id),
  id text collate "C" not null check (id = encode(sha256(record), 'hex')),
  authorization_id uuid not null references sciscape_private.rating_grants(id),
  accepted_at timestamptz not null default clock_timestamp(),
  record bytea not null check (octet_length(record) between 1 and 16384),
  signature bytea not null check (octet_length(signature) = 64)
);
create trigger rating_details_immutable before update or delete on sciscape_private.rating_details
  for each row execute function sciscape_private.rating_event_immutable();

create view sciscape_catalog_v1.rating_details with (security_barrier = true) as
select d.rating_id, d.id, d.accepted_at, r.publication_id, r.key_x, r.rubric, r.model, r.run_id,
       convert_from(d.record, 'UTF8')::jsonb as details,
       replace(encode(d.record, 'base64'), E'\n', '') as record_base64,
       replace(encode(d.signature, 'base64'), E'\n', '') as signature_base64
  from sciscape_private.rating_details d
  join sciscape_catalog_v1.ratings r on r.id = d.rating_id;

-- The Edge Function checks signatures and the closed detail schema. Serialize
-- on one signer (also used for revisions and revocations) and validate the
-- entire batch before inserting anything. Replays preserve the first receipt.
create function sciscape_private.record_rating_details(p_items jsonb, p_requester_ip inet)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  b bytea;
  v jsonb;
  x_signer text;
  grant_id uuid;
  parent sciscape_private.rating_events%rowtype;
  prior sciscape_private.rating_details%rowtype;
  blocked jsonb;
  ids text[] := '{}';
  receipts jsonb := '[]';
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 16 then
    raise exception using errcode = '22023', message = 'invalid details batch';
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    b := decode(item ->> 'record_base64', 'base64');
    v := sciscape_private.json_bytes(b);
    if v ->> 'schema' is distinct from 'sciscape-rating-details/0.1'
       or octet_length(b) > 16384 or v ->> 'rating_id' = any(ids)
       or octet_length(decode(item ->> 'signature_base64', 'base64')) is distinct from 64 then
      raise exception using errcode = '22023', message = 'invalid details record';
    end if;
    if x_signer is null then
      x_signer := sciscape_private.jwk_x(v -> 'public_key');
      select id into grant_id from sciscape_private.rating_grants
       where key_x = x_signer and rubric = 'discovery/0.1' and retired_at is null
         and granted_at <= clock_timestamp() for share;
      if not found then
        return sciscape_private.api_error(403, 'unauthorized_rater', 'No active grant for this key and rubric', false);
      end if;
      perform 1 from sciscape_private.signing_keys where x = x_signer for update;
      if exists (select 1 from sciscape_private.revocations where key_x = x_signer) then
        return sciscape_private.api_error(403, 'revoked_key', 'Signing key is revoked', false);
      end if;
    elsif sciscape_private.jwk_x(v -> 'public_key') is distinct from x_signer then
      raise exception using errcode = '22023', message = 'mixed signing keys';
    end if;
    select * into parent from sciscape_private.rating_events where id = v ->> 'rating_id'
      and key_x = x_signer and rubric = 'discovery/0.1';
    if not found then
      return sciscape_private.api_error(404, 'not_found', 'Unknown rating for this signer', false);
    end if;
    blocked := sciscape_private.check_request_blocks(parent.publication_id, p_requester_ip, '{}', null, x_signer);
    if not (blocked ->> 'ok')::boolean then return blocked; end if;
    if not exists (select 1 from sciscape_catalog_v1.ratings where id = parent.id) then
      return sciscape_private.api_error(404, 'not_found', 'Rating must be current and visible', false);
    end if;
    if exists (
      select 1 from jsonb_each(parent.assessment -> 'scores') s
       where (s.value ->> 'score')::integer is distinct from
         (select max((f -> 'estimates' ->> s.key)::integer) from jsonb_array_elements(v -> 'findings') f)
    ) then
      return sciscape_private.api_error(422, 'score_mismatch', 'Finding maxima must match rating scores', false);
    end if;
    select * into prior from sciscape_private.rating_details where rating_id = parent.id;
    if found and (prior.record <> b or prior.signature <> decode(item ->> 'signature_base64', 'base64')) then
      return sciscape_private.api_error(409, 'details_conflict', 'Rating already has different details', false);
    end if;
    ids := array_append(ids, parent.id);
  end loop;

  for i in 1..cardinality(ids) loop
    item := p_items -> (i - 1);
    b := decode(item ->> 'record_base64', 'base64');
    insert into sciscape_private.rating_details(rating_id, id, authorization_id, record, signature)
      values (ids[i], encode(sha256(b), 'hex'), grant_id, b, decode(item ->> 'signature_base64', 'base64'))
      on conflict (rating_id) do nothing;
    select * into strict prior from sciscape_private.rating_details where rating_id = ids[i];
    receipts := receipts || jsonb_build_object('rating_id', prior.rating_id, 'id', prior.id, 'accepted_at', prior.accepted_at);
  end loop;
  return jsonb_build_object('ok', true, 'items', receipts);
end $$;

-- Reuse single-rating admission and the attachment checks in one transaction.
-- The exception block undoes earlier inserts (including trigger effects) on
-- a returned refusal. Unexpected exceptions propagate to the caller.
create function sciscape_private.record_rating_batch(p_ratings jsonb, p_details jsonb, p_requester_ip inet)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  bytes bytea;
  signer text;
  doc jsonb;
  result jsonb;
  summaries jsonb := '[]';
  receipts jsonb := '[]';
  i integer;
begin
  if jsonb_typeof(p_ratings) is distinct from 'array' or jsonb_typeof(p_details) is distinct from 'array'
     or jsonb_array_length(p_ratings) not between 1 and 16
     or jsonb_array_length(p_ratings) <> jsonb_array_length(p_details) then
    raise exception using errcode = '22023', message = 'invalid rating batch';
  end if;
  for i in 0..jsonb_array_length(p_ratings)-1 loop
    item := p_ratings -> i;
    bytes := decode(item ->> 'record_base64', 'base64');
    doc := sciscape_private.json_bytes(bytes);
    if i = 0 then
      signer := sciscape_private.jwk_x(doc -> 'public_key');
    end if;
    if sciscape_private.jwk_x(doc -> 'public_key') is distinct from signer then
      raise exception using errcode = '22023', message = 'mixed signing keys';
    end if;
    result := sciscape_private.record_rating(bytes, decode(item ->> 'signature_base64', 'base64'), p_requester_ip);
    if result ->> 'ok' is distinct from 'true' then
      raise sqlstate 'P5001';
    end if;
    summaries := summaries || (result - 'ok' - 'http_status');
  end loop;

  result := sciscape_private.record_rating_details(p_details, p_requester_ip);
  if result ->> 'ok' is distinct from 'true' then
    raise sqlstate 'P5001';
  end if;
  for i in 0..jsonb_array_length(p_ratings)-1 loop
    item := result -> 'items' -> i;
    if item ->> 'rating_id' is distinct from summaries -> i ->> 'id' then
      raise exception using errcode = '22023', message = 'mismatched parent';
    end if;
    receipts := receipts || jsonb_build_object('rating', summaries -> i, 'details', item);
  end loop;
  return jsonb_build_object('ok', true, 'items', receipts);
exception when sqlstate 'P5001' then
  return result;
end $$;
