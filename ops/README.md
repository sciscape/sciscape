# Operations

Deployments are manual, separate from PR tests. Install the pinned Node and Python
workspace dependencies first. The supplied scripts refuse an unspecified
environment. They never touch the legacy application or its database.

1. Provision a new project using `infra/terraform` and review its plan.
2. Set a protected `PGSERVICE` entry for that project. Run `SCISCAPE_ENV=test ops/deploy/migrate.sh`.
3. Configure Edge secrets `SCISCAPE_DATABASE_URL` and `SCISCAPE_GATEWAY_SECRET`.
   Configure Worker secrets `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GATEWAY_SECRET`.
   The two gateway values must match. Do not expose the gateway secret in client code.
4. Run `SCISCAPE_ENV=test SUPABASE_PROJECT_REF=NEW_REF ops/deploy/release.sh`.
5. Exercise admission, a second archive, source failure, revocation, moderation,
   timestamp retries and a backup/restore drill in that environment.
6. Repeat in production; attach `sciscape.io` only after smoke tests pass.

The Worker schedule processes one durable timestamp or mirror-recheck job per minute.
Repeated identical open reports within one day are combined; source rechecks have
a durable unique work key. Only server retrieval checks change mirror availability. A database
slot serializes FreeTSA acquisition to at most one request per second across all
Sciscape workers sharing an egress. Keep other clients behind that egress subject
to the same quota. Jobs retry with bounded exponential delay; failures do not
change admission. Monitor pending job age and attempt counts.

Backups use `PGSERVICE`/`.pgpass`, keeping DSNs and passwords out of command lines.
Run `python ops/backup/backup.py /protected/backups`. Encrypt and upload checkpoints
using your organization's backup transport. The optional R2 bucket stays private.
`ops/restore/restore.py` verifies the archive hash and refuses existing schemas.
Rehearse restoration in an empty, isolated database before enabling public reads.

Moderation changes must acquire advisory transaction lock `719320101`, insert a
new `block_events` row, and commit. Never delete history. Public routes use no-store
responses and the same database visibility predicate; failures return 503.
