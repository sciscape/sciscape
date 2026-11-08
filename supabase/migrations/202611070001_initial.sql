create schema if not exists sciscape_private;
create schema if not exists sciscape_catalog_v1;
revoke all on schema sciscape_private from public;
create table sciscape_private.publications (
 id text primary key check (id ~ '^[0-9a-f]{64}$'),
 public_key jsonb not null check (jsonb_typeof(public_key)='object' and public_key ?& array['kty','crv','x'] and public_key->>'kty'='OKP' and public_key->>'crv'='Ed25519' and public_key->>'x' ~ '^[A-Za-z0-9_-]{43}$'),
 accepted_at timestamptz,
 manifest bytea, signature bytea, sci_json bytea,
 metadata jsonb,
 check ((accepted_at is null and manifest is null and signature is null and sci_json is null and metadata is null)
     or (accepted_at is not null and manifest is not null and octet_length(signature)=64 and sci_json is not null and metadata is not null))
);
create table sciscape_private.locations (
 publication_id text references sciscape_private.publications(id), descriptor text,
 verified_at timestamptz not null default now(), policy_version text not null default '0.1',
 retrieval_status text not null default 'available' check (retrieval_status in ('available','failed','blocked')),
 checked_at timestamptz not null default now(), primary key(publication_id,descriptor)
);
create index publications_key on sciscape_private.publications ((public_key->>'x'));
create table sciscape_private.account_claims (
 id text primary key check (id ~ '^[0-9a-f]{64}$'), public_key jsonb not null,
 account_type text not null, account_id text not null,
 record bytea not null, signature bytea not null check(octet_length(signature)=64),
 expires timestamptz not null, checked_at timestamptz not null,
 qualifying boolean not null default false
);
create index claims_key on sciscape_private.account_claims ((public_key->>'x'));
create table sciscape_private.admission_claims (
 publication_id text references sciscape_private.publications(id), claim_id text references sciscape_private.account_claims(id),
 primary key(publication_id,claim_id)
);
create table sciscape_private.revocations (
 x text primary key check(x ~ '^[A-Za-z0-9_-]{43}$'), record bytea not null,
 signature bytea not null check(octet_length(signature)=64), verified_at timestamptz not null default now()
);
create table sciscape_private.timestamp_proofs (
 digest text primary key, publication_id text references sciscape_private.publications(id),
 signature_hash text not null, proof bytea not null,
 trust_result jsonb not null, checked_at timestamptz not null default now()
);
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
create view sciscape_private.visible as
 select * from sciscape_private.publications p where not sciscape_private.blocked(p.id,p.public_key->>'x');
create view sciscape_catalog_v1.citations with (security_barrier=true) as
 select p.id as source_id, (c.ordinality-1)::integer as position, c.value->>'target' as target,
 coalesce(c.value->'relations','[]'::jsonb) as relations,c.value->>'reason' as reason,
 c.value->>'target_key' as target_key
 from sciscape_private.visible p cross join lateral jsonb_array_elements(coalesce(p.metadata->'citations','[]'::jsonb)) with ordinality c(value,ordinality)
 where p.accepted_at is not null and not exists(
  select 1 from sciscape_private.publications t where c.value->>'target'='sci:sha256:'||t.id and sciscape_private.blocked(t.id,t.public_key->>'x'));
create view sciscape_catalog_v1.citation_counts with (security_barrier=true) as
 select target_key,count(distinct source_id) as count,now() as updated_at from sciscape_catalog_v1.citations group by target_key;
create view sciscape_catalog_v1.publications with (security_barrier=true) as
 select p.id,p.public_key,p.accepted_at,p.metadata->>'title' as title,p.metadata->>'abstract' as abstract,
 coalesce(p.metadata->'categories','[]'::jsonb) as categories,coalesce(p.metadata->'keywords','[]'::jsonb) as keywords,
 coalesce(p.metadata->'display','[]'::jsonb) as display,
 exists(select 1 from sciscape_private.revocations r where r.x=p.public_key->>'x') as revoked,
 coalesce((select jsonb_agg(distinct jsonb_build_object('type',c.account_type,'id',c.account_id)) from sciscape_private.admission_claims a join sciscape_private.account_claims c on c.id=a.claim_id where a.publication_id=p.id),'[]'::jsonb) as admission_accounts,
 coalesce((select jsonb_agg(distinct jsonb_build_object('type',c.account_type,'id',c.account_id)) from sciscape_private.account_claims c where c.public_key->>'x'=p.public_key->>'x' and c.expires>now() and not exists(select 1 from sciscape_private.revocations r where r.x=c.public_key->>'x')),'[]'::jsonb) as current_accounts,
 (select max(c.checked_at) from sciscape_private.account_claims c where c.public_key->>'x'=p.public_key->>'x') as association_checked_at,
 coalesce((select jsonb_agg(l.descriptor order by l.descriptor) from sciscape_private.locations l where l.publication_id=p.id and l.retrieval_status='available' and not exists(select 1 from sciscape_private.active_blocks b where b.target_type='source' and b.target_value=l.descriptor)),'[]'::jsonb) as descriptors,
 'last_server_check'::text as source_status,
 to_tsvector('simple',coalesce(p.metadata->>'title','')||' '||coalesce(p.metadata->>'abstract','')||' '||coalesce(p.metadata->'keywords','[]'::jsonb)::text) as search_text,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c where c.target_key='sci:sha256:'||p.id) as citing_publications,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '24 hours') as citing_publications_24h,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '48 hours') as citing_publications_48h,
 (select count(distinct c.source_id) from sciscape_catalog_v1.citations c join sciscape_private.publications s on s.id=c.source_id where c.target_key='sci:sha256:'||p.id and s.accepted_at>now()-interval '7 days') as citing_publications_7d
 from sciscape_private.visible p where p.accepted_at is not null;
create view sciscape_catalog_v1.totals with (security_barrier=true) as
 select (select count(*) from sciscape_catalog_v1.publications) as publications,
 (select count(*) from (select distinct source_id,target_key from sciscape_catalog_v1.citations) c) as citations,now() as updated_at;
-- No private records or mutation RPCs are exposed to anon/authenticated.
revoke all on all tables in schema sciscape_private from public;
revoke execute on all functions in schema sciscape_private from public;
alter default privileges in schema sciscape_private revoke execute on functions from public;
alter default privileges in schema sciscape_private revoke all on tables from public;
grant usage on schema sciscape_catalog_v1 to anon,authenticated;
grant select on all tables in schema sciscape_catalog_v1 to anon,authenticated;
revoke all on schema sciscape_private from anon,authenticated;
revoke all on all tables in schema sciscape_private from anon,authenticated;
revoke execute on all functions in schema sciscape_private from anon,authenticated;
-- Direct table access is defense-in-depth protected even if a future grant is accidental.
do $$ declare t record; begin
 for t in select tablename from pg_tables where schemaname='sciscape_private' loop
 execute format('alter table sciscape_private.%I enable row level security',t.tablename);
 end loop;
end $$;

-- Public views need only this predicate, not private table privileges.
grant execute on function sciscape_private.blocked(text,text) to anon,authenticated;
