# Data and recovery

The initial migration is assembled from `supabase/schemas/01-…08-…sql`, in order.
New migrations are append-only after release. Signed files are `bytea`, parsed
metadata is `jsonb`, and times are `timestamptz`. Original signed `sci.json` retains
publisher bytes; derived citation target keys live only in parsed metadata.

Lookup-only records retain identifiers, signer keys and verified locations. Their
manifest, signature, metadata and admission time stay null together. Catalog
admission sets these fields in one transaction and retains claim evidence and a
timestamp job. No README, supporting file, or complete bundle is stored.

Public views exclude lookup-only and blocked records. Revocation is permanent,
ends current account associations and prevents new admission. It does not erase
prior admissions. Claim expiry does not erase admission or moderation evidence.

Backup format `sciscape-pg-backup/1` is a PostgreSQL custom archive plus a JSON
manifest with UTC creation time, byte length and SHA-256. Include all private
record tables, their sequences, functions, and public view definitions. Omit
verification-lock and rate-limit data. Derived views rebuild from stored records.
Protect the archive as private evidence, including reports and block history.

Restore the archive into an empty isolated database of the same or newer supported
PostgreSQL major version, with `anon` and `authenticated` roles already available.
Validate public privileges, evidence hashes, admission times, revocations, block
history, counts and pending jobs before traffic. Expired running jobs are reclaimed
by their lease timeout. Never overwrite live data as a routine restore operation.
