set local lock_timeout = '3s';

-- Indexes for cache_versions() max() lookups and source recheck scheduling.
create index locations_last_checked_at on sciscape_private.locations (last_checked_at);
create index revocations_verified_at on sciscape_private.revocations (verified_at desc);
create index account_claims_checked_at on sciscape_private.account_claims (checked_at desc);
create index account_claims_invalidated_at on sciscape_private.account_claims (invalidated_at desc) where invalidated_at is not null;

-- Batch version of publication_page_state for citation target resolution (up to 100 IDs).
create function sciscape_private.publication_page_states(p_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if p_ids is null or cardinality(p_ids) > 100 then
    raise exception using errcode = '22023', message = 'ids must contain at most 100 publication ids';
  end if;
  if cardinality(p_ids) = 0 then
    return '{}'::jsonb;
  end if;
  if exists (select 1 from unnest(p_ids) u(id) where u.id is null or u.id !~ '^[0-9a-f]{64}$') then
    raise exception using errcode = '22023', message = 'invalid publication id';
  end if;

  with requested as materialized (
    select distinct id collate "C" as id from unnest(p_ids) as u(id)
  ), blocked_ids as materialized (
    select b.target_value as id
      from sciscape_private.active_blocks b
     where b.target_type = 'publication'
       and b.target_value in (select id from requested)
  )
  select coalesce(jsonb_object_agg(r.id,
           case
             when bi.id is not null or pv.blocked_by is not null then 'blocked'
             when pv.id is null then 'unknown'
             when pv.accepted_at is not null then 'catalog'
             else 'lookup_only'
           end), '{}'::jsonb)
    into v_result
    from requested r
    left join blocked_ids bi on bi.id = r.id
    left join sciscape_private.publication_visibility pv on pv.id = r.id;

  return v_result;
end
$$;

create function sciscape_worker_v1.publication_page_states(ids text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select sciscape_private.publication_page_states(ids) $$;

revoke all on function sciscape_private.publication_page_states(text[]) from public, anon, authenticated, service_role;
grant execute on function sciscape_private.publication_page_states(text[]) to service_role, sciscape_operator;
revoke all on function sciscape_worker_v1.publication_page_states(text[]) from public;
grant execute on function sciscape_worker_v1.publication_page_states(text[]) to anon, authenticated, service_role;
