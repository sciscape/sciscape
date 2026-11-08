create table sciscape_private.timestamp_proofs (
 digest text primary key, publication_id text references sciscape_private.publications(id),
 signature_hash text not null, proof bytea not null,
 trust_result jsonb not null, checked_at timestamptz not null default now()
);
