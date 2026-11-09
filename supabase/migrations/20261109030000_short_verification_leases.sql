-- Short renewable verification leases. Preserve operator-customized durations.
update sciscape_private.settings
   set value = jsonb_set(value, '{verification_lock_seconds}', '5'::jsonb)
 where key = 'submissions' and value ->> 'verification_lock_seconds' = '180';

create or replace function sciscape_private.acquire_verification_lock(p_id text, p_ttl_seconds integer default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_ttl integer := coalesce(p_ttl_seconds, (sciscape_private.setting('submissions') ->> 'verification_lock_seconds')::integer, 5);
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
  return jsonb_build_object('acquired', true, 'owner_token', v_row.owner_token, 'expires_at', v_row.expires_at, 'ttl_seconds', v_ttl);
end
$$;

-- Only the current, unexpired owner may renew. Never resurrect an expired lease.
create or replace function sciscape_private.renew_verification_lock(p_id text, p_owner_token uuid, p_ttl_seconds integer default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_expires timestamptz;
  v_ttl integer := coalesce(p_ttl_seconds, (sciscape_private.setting('submissions') ->> 'verification_lock_seconds')::integer, 5);
begin
  if v_ttl not between 1 and 900 then
    raise exception using errcode = '22023', message = 'lock ttl must be 1..900 seconds';
  end if;
  select l.expires_at into v_expires
    from sciscape_private.verification_locks l
   where l.publication_id = p_id and l.owner_token = p_owner_token
   for update;
  -- Check time after any row-lock wait, not before it: an expired owner must
  -- not revive a lease merely because its renewal was queued before expiry.
  v_now := clock_timestamp();
  if v_expires is null or v_expires <= v_now then return false; end if;
  update sciscape_private.verification_locks l
     set expires_at = v_now + make_interval(secs => v_ttl)
   where l.publication_id = p_id and l.owner_token = p_owner_token;
  return true;
end
$$;

revoke all on function sciscape_private.renew_verification_lock(text, uuid, integer) from public, anon, authenticated;
grant execute on function sciscape_private.renew_verification_lock(text, uuid, integer) to service_role;
