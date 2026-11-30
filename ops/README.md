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
A separate minute tick refreshes the shared catalog totals only when dirty and
at least five minutes old. Admissions, citation edits, moderation events and
retained account associations invalidate it; proofs, votes and routine claim
checks do not. The single refresh uses a scoped 64 MB `work_mem` budget; other queries keep
their existing settings. Reads serve the previous snapshot during refresh or a
failed job. Failed refreshes retry on the next minute tick.
Check `sciscape_catalog_v1.totals.updated_at` and the cron run history if counts
stop updating. The snapshot is excluded from backups and rebuilt after restore.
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

### Production schedule

The **Production database backup** workflow runs hourly at :17 UTC. It packages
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
Route workflow failures to operators. The separate :47 UTC freshness job fails
when no completed hourly backup is less than two hours old.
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

## Cross-post a publication to AlphaXiv

The [AlphaXiv AI Track](https://www.alphaxiv.org/ai-track) accepts automated
submissions. Authors can submit with their own AlphaXiv account, and operators
can submit papers on behalf of authors. A project can authorize Sciscape to
submit eligible papers in advance. Keep the permission on record and create a
job with the paper's approved byline and AI disclosure. The
[submission policy](https://www.alphaxiv.org/docs/submission-policy) describes
the publication terms.

Install web dependencies with `npm ci --prefix web`. The uploader uses installed
Google Chrome (or `CHROME_PATH`) and Node 22+. Set
`ALPHAXIV_API_KEY` from AlphaXiv Settings → MCP/API for uploads. Operators
also set `DATABASE_URL` to a Sciscape operator connection and can set `PSQL`
when the client is outside PATH. The renderer uses `https://sciscape.io` by
default. Set `SCISCAPE_ORIGIN` for a different Sciscape deployment.

An approved job is a JSON file with these fields. Substitute the full SCI hash
and the paper's actual authors, stage ratings, and tool contributions.
An empty `authors` array means there are no human authors. Optional `title`
and `abstract` override the metadata AlphaXiv extracts from the PDF.

```json
{
  "sci_id": "<64-character SCI publication ID>",
  "attested": true,
  "authors": ["Approved author name"],
  "ai_disclosure": {
    "stages": {
      "idea": "mixed",
      "literature": "ai",
      "experiments": "ai",
      "analysis": "mixed",
      "writing": "ai"
    },
    "tools": [
      {
        "model": "Model name",
        "harness": "Agent harness name",
        "contribution": "Description of its contribution"
      }
    ]
  }
}
```

Authors can submit a cataloged paper using their own AlphaXiv key.

```sh
node web/scripts/alphaxiv.mjs crosspost /path/to/approved-paper.json
```

Send the resulting SCI ID and public AlphaXiv URL to `hi@sciscape.io` so an
operator can verify and add the link. Authors who uploaded directly to AlphaXiv
can send the same information if they used the Sciscape PDF.

Operators can process approved jobs sequentially with one AlphaXiv account and
write the verified links as they publish. A job whose link is already registered
is skipped. The batch stops when a job needs attention.

```sh
node web/scripts/alphaxiv.mjs submit /secure/approved/*.json
node web/scripts/alphaxiv.mjs check "$SCI_ID" "$ALPHAXIV_URL"
node web/scripts/alphaxiv.mjs link "$SCI_ID" "$ALPHAXIV_URL"
```

Both submission commands render via Sciscape's `/pdf/` route and use
[AlphaXiv MCP](https://www.alphaxiv.org/docs/mcp). AlphaXiv permits one active
submission per account. Use one runner per account and keep its receipt
directory (`ALPHAXIV_STATE_DIR`, default `~/.local/state/sciscape/alphaxiv` or
under `XDG_STATE_HOME`) across runs. Run the same job again to verify and record
a saved publication response. If review is still pending or the response was
lost, use the AlphaXiv Publish dashboard to find the public URL, then use
`link` to complete the job. If a killed process leaves a lock directory, remove
it after confirming the process has stopped. Keep the submission receipt for
reconciliation.

`check` verifies a public paper's embedded SCI identifier and manifest SHA-256.
`link` performs the same verification and records the immutable AlphaXiv version
for the Sciscape publication page. For a withdrawn paper, an operator can remove
its row in `sciscape_private.alphaxiv_publications`.
