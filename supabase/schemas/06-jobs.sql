create table sciscape_private.jobs (
 id bigint generated always as identity primary key, kind text not null, work_key text not null unique,
 input jsonb not null, state text not null default 'pending' check(state in ('pending','running','complete','failed')),
 attempts integer not null default 0, next_attempt timestamptz not null default now(), completed_at timestamptz,
 owner uuid, lease_until timestamptz
);
create table sciscape_private.verification_locks (
 publication_id text primary key, owner uuid not null, expires timestamptz not null
);
create table sciscape_private.rate_limits (
 bucket text primary key, next_allowed timestamptz not null
);
create function sciscape_private.acquire(pid text, token uuid, client_ip text) returns boolean
language plpgsql set search_path='' as $$
 declare got text;
 begin
  if exists(select 1 from sciscape_private.active_blocks where target_type='ip' and target_value=client_ip) then raise exception 'blocked'; end if;
  insert into sciscape_private.rate_limits values('ip:'||client_ip,clock_timestamp()+interval '1 second')
    on conflict(bucket) do update set next_allowed=excluded.next_allowed
    where sciscape_private.rate_limits.next_allowed<=clock_timestamp() returning bucket into got;
  if got is null then return false; end if;
  got:=null;
  insert into sciscape_private.verification_locks values(pid,token,clock_timestamp()+interval '150 seconds')
    on conflict(publication_id) do update set owner=excluded.owner,expires=excluded.expires
    where sciscape_private.verification_locks.expires<clock_timestamp() returning publication_id into got;
  return got is not null;
 end;
$$;
