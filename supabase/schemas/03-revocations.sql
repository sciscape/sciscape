create table sciscape_private.revocations (
 x text primary key check(x ~ '^[A-Za-z0-9_-]{43}$'), record bytea not null,
 signature bytea not null check(octet_length(signature)=64), verified_at timestamptz not null default now()
);
