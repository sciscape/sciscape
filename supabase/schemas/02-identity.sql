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
