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
revoke all on function sciscape_private.record_rating_batch(jsonb, jsonb, inet) from public, anon, authenticated, service_role;
grant execute on function sciscape_private.record_rating_batch(jsonb, jsonb, inet) to service_role;
