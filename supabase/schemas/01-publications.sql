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
