# Operations

Deployment, backup, and restore scripts. Formats and retention are in
[docs/data.md](../docs/data.md); infrastructure ownership is in
[infra/README.md](../infra/README.md).

```text
ops/
├── lib/common.sh        # shared helpers, table lists
├── deploy/deploy.sh     # release migrations, functions, worker, cron
├── deploy/cron.sql      # Supabase Cron schedules (Vault-held secrets)
├── backup/backup.sh     # pg_dump of sciscape_private
├── backup/checkpoint.sh # optional CSV checkpoint, optional R2 upload
├── restore/restore.sh   # restore a dump or checkpoint into a fresh database
├── landscape/           # tools for making Landscape journal issues (README.md)
└── tests/run.sh         # round trip and guard tests on a throwaway cluster
```

Scripts run with bash 3.2 or later and PostgreSQL 17 client tools.

## Deploy

```sh
ops/deploy/deploy.sh test all --dry-run       # print the plan
ops/deploy/deploy.sh test migrations functions
ops/deploy/deploy.sh production all --yes
```

Targets: `check` (migrations vs schemas), `migrations` (`supabase db push`),
`functions` (`supabase functions deploy` for each `supabase/functions/*`
folder not starting with `_`), `worker` (`wrangler deploy --env <env>` including its
secrets atomically), `cron` (`psql -f ops/deploy/cron.sql`), `all`.

The script refuses a dirty working tree (including untracked files), requires
`--yes` for production, and reads secrets from an environment file outside
the repository, default `~/.config/sciscape/<env>.env` (mode 600):

```sh
SCISCAPE_ENVIRONMENT=test            # must match the ENV argument
SUPABASE_PROJECT_REF=...
SUPABASE_ACCESS_TOKEN=...
SUPABASE_DB_PASSWORD=...
SUPABASE_DB_HOST=aws-...pooler.supabase.com  # session pooler, port 5432
# Alternatively, supply a complete DATABASE_URL for a local/operator deploy.
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
SCISCAPE_GATEWAY_SECRET=...          # same value as TF_VAR_gateway_secret
SCISCAPE_CRON_SECRET=...             # same value as TF_VAR_cron_secret
SUPABASE_ANON_KEY=...                # public anon key, uploaded as a Worker secret
```

For CI, `--from-env` reads the same keys from the process environment instead.
The two input modes are mutually exclusive. All required variables are checked
before any remote change.

Order for a release: `check`, `migrations`, `functions`, `cron`, `worker`. Migrations
must stay compatible with the previously deployed functions and Worker until
those are released. Infrastructure changes go through Terraform, not this script.

See [deployment automation and bootstrap](../docs/deployment.md). `select-target.sh`
compares with the last successfully smoke-tested release; missing history causes a
full release. `smoke.py ORIGIN COMMIT` checks the running Worker revision, database
catalog, discovery document, home page, and reader without writing data.

Cron checks timestamp jobs every minute and source rechecks every five minutes,
but only calls an Edge Function when its queue has due pending work or an expired
lease. Idle queues, future retries, and jobs with active leases do not trigger
calls. Workers still claim jobs under locks; another consumer can take the work
between the check and invocation. Hourly database maintenance is unchanged.
Apply the `cron` target (also included in `all`) to update existing schedules.

## Back up

```sh
ops/backup/backup.sh --db-url "$DATABASE_URL" --out-dir /secure/backups
ops/backup/checkpoint.sh --db-url "$DATABASE_URL" --out-dir /secure/ckpt/$(date -u +%F) \
  --upload s3://sciscape-checkpoints-production/checkpoints   # needs aws CLI, R2_ENDPOINT
```

`backup.sh` dumps `sciscape_private` (schema and data, without
`verification_locks` and `rate_limits` data) and writes row counts read from
the dump. `checkpoint.sh` exports every record table except those two from one
snapshot, omitting generated and derived columns. Encrypt backups at rest and
keep them out of Git (`backups/` and `*.dump` are git-ignored).

## Restore

1. Create a fresh database (new Supabase project or branch) and apply the same
   migrations: `supabase db push` (or `supabase/tests/database/lib.sh` locally).
2. Restore:

   ```sh
   ops/restore/restore.sh --db-url "$TARGET_URL" --dump /secure/backups/sciscape-<UTC>.dump
   ops/restore/restore.sh --db-url "$TARGET_URL" --checkpoint /secure/ckpt/<date>
   ```

The restore verifies checksums and the migration version, refuses a target
with existing records, loads tables in foreign-key order in one transaction,
replaces seeded settings with the backup's, resets identity sequences, rebuilds
derived data, and checks every table's row count before committing. Blocks are
restored with `block_events`, so blocked publications stay hidden.

## Test

```sh
ops/tests/run.sh                         # needs PostgreSQL 17, Python 3, git
SHELLCHECK=/path/to/shellcheck ops/tests/run.sh
```

The test seeds a migrated database (claims, revocation, blocks and clears,
reports, proofs, multi-line text, transient rows), backs it up, restores into
fresh databases from both the dump and a checkpoint, compares content
fingerprints of every record table and the public views, and checks the
restore and deploy guards. It also executes the production cron commands against
real job rows with a recording HTTP stub, checking idle queues, retry timing,
lease recovery, and one invocation per tick even with multiple due jobs.

## Catalog search embeddings

Apply the catalog search migration before deploying the Worker. Keyword search
works immediately. To enable semantic matches, populate the derived embedding
table with the same BGE model and pooling used by the Worker's `AI` binding.

Run the resumable backfill with Node 22+, `psql` connection variables for a database
operator with write access, and `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` with Workers AI access.

```sh
node ops/search/backfill.mjs 1000
```

Only public titles, keywords, and abstracts are embedded. Run the command again
to index newly admitted papers. Embeddings can be rebuilt from signed metadata
after a restore. Keep the model and pooling settings in sync between the
backfill and Worker. Query inference uses a 450 ms deadline and falls back to
lexical ranking on failure.
