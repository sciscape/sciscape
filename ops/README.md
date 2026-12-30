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
`plugin-paths.sh PREVIOUS [CURRENT]` lists the changed files the sci plugin reads,
so Deploy knows when to start its live checks.

Cron checks timestamp jobs every minute and source rechecks every five minutes,
but only calls an Edge Function when its queue has due pending work or an expired
lease. Idle queues, future retries, and jobs with active leases do not trigger
calls. Workers still claim jobs under locks; another consumer can take the work
between the check and invocation. Hourly database maintenance is unchanged.
A separate minute tick refreshes the shared catalog totals only when dirty and
at least five minutes old. Admissions, citation edits, moderation events and
retained account associations invalidate it; proofs, votes and routine claim
checks do not. The single refresh uses a scoped 64 MB `work_mem` budget; other queries keep
their existing settings. Reads serve the previous snapshot during refresh or a
failed job. Failed refreshes retry on the next minute tick.
Check `sciscape_catalog_v1.totals.updated_at` and the cron run history if counts
stop updating. The snapshot is excluded from backups and rebuilt after restore.
The contributor directory has a separate minute job on the same schedule. It refreshes dirty or expiring lists, with the same five-minute interval for ordinary changes. A moderation or claim invalidation hides the affected snapshot and makes it eligible for immediate refresh on the next tick. Restore rebuilds the contributor snapshot from source records.
The homepage campaign activity job runs on its own minute tick and refreshes the rolling 24-hour snapshot at five-minute intervals. Visibility changes make it due on the next tick. Check `sciscape_private.campaign_field_activity_cache.updated_at` and the cron run history if the sidebar is unavailable. The first tick initializes the snapshot after deployment, and restore rebuilds it from source records.
Each scheduled refresh has a 30-second transaction limit and uses the database's normal `work_mem`. Check refresh duration and temporary file usage before tuning memory for this query.
The deploy `cron` stage warms the default homepage publication feed before deploying the Worker. Check `sciscape_private.homepage_feed_cache.updated_at` and the `sciscape-homepage-feed` job if the page indicates that its feed is unavailable.
Apply the `cron` target (also included in `all`) to update existing schedules.

## Read-only outage diagnostics

Run **Infrastructure → diagnostics** manually from `main` in GitHub Actions.
The probes live in `infra/diagnostics`; this action does not run Terraform or deploy.
It uses the existing production secrets inside the runner; it does not export them.
Two short database samples report aggregate connection/wait states, ungranted locks,
and database counters. HTTP probes compare direct Supabase access with the website.
Database sessions are read-only with connection, statement and process timeouts.
Logs omit credentials, SQL query text, publication contents and HTTP response bodies.
Probe errors are reported as results: a green workflow does not mean the site is healthy.
These probes do not measure visitor traffic or CPU, and do not restart or modify services.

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

### Production schedule

The **Production database backup** workflow checks at :17, :37, :47 and :57 UTC. Each
scheduled run takes a backup if the previous verified hourly dump is at least
50 minutes old or missing. This lets a later run recover after GitHub delays or
drops a trigger. GitHub can still delay or drop all scheduled runs in a period.
The workflow packages
the compressed PostgreSQL dump and its manifest in a single archive, uploads it
over TLS to the private `sciscape-checkpoints-production` R2 bucket, and downloads
it to verify SHA-256 before marking the upload complete. R2 encrypts stored
objects. The manifest records the database and dump-tool versions, applied migrations, dump checksum,
byte count, row counts, excluded tables, UTC times, and available Git and Actions
context. Connection credentials are kept out of the manifest.

In the GitHub `production` environment, restrict deployments to `main` and set:

- Secrets `SCISCAPE_BACKUP_R2_ACCESS_KEY_ID` and
  `SCISCAPE_BACKUP_R2_SECRET_ACCESS_KEY` for an R2 token scoped to this bucket.

The scheduled workflow uses the existing production deploy credentials and TLS
session pooler. The migration gate uses the deploy command's exact connection.
GitHub queues hourly dumps and production deploys in the same concurrency group.
For local production deploys, include the activation flag and bucket credentials
in the external environment file to use the same gate.

Manually dispatch the workflow from `main` and restore an uploaded archive in
an isolated database. Then set the repository variable
`SCISCAPE_BACKUPS_ENABLED=true` to enable the
schedule and make verified backups a prerequisite for production migrations.
Route workflow failures to operators. The independent :47 UTC freshness job
fails when the latest verified hourly backup is more than two hours old, even
if a recovery backup is also queued. Use the manual `check_only` option to run
that check on demand. A normal manual dispatch always takes a new backup.
After enabling the repository variable, confirm both scheduled jobs run.

Retention keeps six verified hourly dumps, the first successful dump for each
of the latest 14 backup days and eight backup weeks, and pre-migration dumps
for 30 days. Cleanup runs after a verified hourly upload and is scoped to
`sql-backups/v1/` in the production bucket.

## Restore

For an hourly or pre-migration R2 backup, choose an archive with a matching
`.verified.json` receipt and check its SHA-256 after downloading. Extract the
archive into a secure directory. Check out the release whose migrations end at
the manifest's `migration_version` and use that release's restore tools. In a
pre-migration dump, the recorded backup code commit is the incoming release,
while the database is still at the previous migration version.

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

### Cloudflare D1 search

Provision a D1 database named `sciscape-search` in the production Cloudflare
account and enable read replication. Pin the non-secret UUID in
`web/d1/search/bindings.json` under `production`. The test environment uses its
own `sciscape-test-search` UUID. The existing Cloudflare deployment token
requires account-level **D1 Write** to apply migrations. The sync uses the
existing Supabase anon key and gateway secret.

Run **Deploy** with target `all` after configuring the binding. It applies the
Supabase feed migration and deploys its Edge Function before applying D1
migrations and publishing the Worker. The Worker syncs documents every five
minutes, with an ID-ordered backfill and a publication change queue. It reconciles
derived data after broad moderation changes and on a two-hour sweep. During
backfill, the previous D1 keyword path remains available and uses the existing
30-minute sync threshold.
Verify `/api/search?q=gaia&limit=1` and
`sci search Gaia --in https://sciscape.io --limit 2`. The Worker logs scheduled
sync failures. A `null` UUID uses the existing search path. A release with a
pinned UUID stops before deploying the Worker if applying D1 migrations fails.

D1 is derived storage. After restoring Supabase to an earlier checkpoint, provision
a fresh D1 index and update its pinned UUID so the first backfill builds from
the restored catalog.

The edge search projection syncs moderation independently every minute. Verify
the production Worker has both schedules and read `search_edge_state` in the D1
console. `projection_ready = 1` means the card backfill is complete and moderation
was fresh when search cut over. Edge search rejects moderation older than five
minutes, while older document snapshots can still serve eligible cards.
`policy_observed_at` is the PostgreSQL snapshot time in Unix milliseconds.
Verify that the current `/api/search` cursor uses backend `edge`, then check a
campaign query and the released SCI CLI against production. No resize is needed
to deploy this change. Base any compute reduction on peak submission latency,
database CPU, I/O balance, queue age, and the remaining catalog traffic after
the projection has served real workloads.

If the Worker is rolled back to the first-generation index, run the following in
D1 before redeploying edge search. This warms a fresh card projection while the
previous search is still serving and picks up any changes made during rollback.

```sql
UPDATE search_edge_state SET projection_ready = 0, projection_started = 0 WHERE singleton = 1;
```

### Stage a D1 search seed from R2

Run **Stage D1 search from R2** on `main`. It verifies the latest hourly archive
against its R2 receipt and restores it into a disposable PostgreSQL cluster.
It exports the existing public search projection and bulk-imports those cards
into a new D1 database with read replication. The workflow checks the imported
card count and the full-text index and prints the staged database ID.

To complete an in-progress upgrade of a populated production D1 index, enable
**Complete the live warmup** in the workflow. It fills only existing
first-generation rows with missing cards whose metadata matches the seed. It
keeps newer cards and relies on the normal change sync for missed or changed
records. The existing binding can serve the new search when every row has a
card, the change sync is current, and campaign data and moderation are ready.
Early cutover also requires an archive from the last two hours and a matching
broad moderation version.
The staged database stays isolated and can be kept as a seed or removed after
verification. It has no live moderation and starts with `projection_ready = 0`.

Use an archive made with the current database migrations. To test a verified
archive in local Workerd, run `bash ops/search-seed/stage.sh --local --archive
FILE --receipt FILE` with PostgreSQL 17 and the installed `web` dependencies.
