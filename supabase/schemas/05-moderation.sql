create table sciscape_private.block_events (
 id bigint generated always as identity primary key,
 target_type text not null check(target_type in ('publication','key','domain_pattern','domain','github','huggingface','source','ip')),
 target_value text not null, blocked boolean not null, reason text not null,
 operator text not null, changed_at timestamptz not null default now(),
 check(target_type <> 'domain_pattern' or target_value ~ '^\*\.[a-z0-9][a-z0-9.-]+[a-z0-9]$')
);
create index latest_blocks on sciscape_private.block_events(target_type,target_value,id desc);
create view sciscape_private.active_blocks as
 select target_type,target_value from
 (select distinct on(target_type,target_value) * from sciscape_private.block_events order by target_type,target_value,id desc) b where blocked;
create function sciscape_private.blocked(pid text, x text) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from sciscape_private.active_blocks b where
 (b.target_type='publication' and b.target_value=pid) or
 (b.target_type='key' and b.target_value=x) or exists (
  select 1 from sciscape_private.account_claims c where c.public_key->>'x'=x and
  ((b.target_type=c.account_type and b.target_value=c.account_id) or
   (b.target_type='domain_pattern' and c.account_type='domain' and
    right(c.account_id,length(b.target_value)-1)=substring(b.target_value from 2)))));
$$;
create table sciscape_private.reports (
 id uuid primary key default gen_random_uuid(), publication_id text references sciscape_private.publications(id),
 kind text not null check(kind in ('mirror_failure','content')), descriptor text,
 reason text not null check(length(reason) between 1 and 2500), review_state text not null default 'open',
 decision text, operator text, created_at timestamptz not null default now(), reviewed_at timestamptz
);
