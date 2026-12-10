# Supabase

Database, PostgREST catalog, and Edge Functions for Sciscape. The database
contract (tables, functions, roles, error codes) is in
[docs/data.md](../docs/data.md).

```text
supabase/
├── config.toml          # Local CLI config; remote settings are owned by Terraform
├── schemas/             # Current SQL definitions by subject (declarative)
├── migrations/          # Ordered changes applied to deployed databases
├── functions/           # Edge Functions (one folder per operation)
├── tests/database/      # PostgreSQL 17 + PostgREST tests
└── tests/functions/     # Edge Function unit and integration tests (deno test)
```

## Run the database tests

Requirements: PostgreSQL 17 client and server binaries (`initdb`, `pg_ctl`,
`psql`, `pg_dump`), PostgREST, Python 3, and `curl`. On macOS:
`brew install postgresql@17 postgrest`.

```sh
supabase/tests/database/run.sh            # everything
supabase/tests/database/run.sh --no-rest  # skip the PostgREST contract test
supabase/tests/database/check_schema_drift.sh
```

To compare the pre-search two-request catalog path, original PR #41 RPC, and
current RPC on synthetic catalogs (requires the same tools and Git history):

```sh
bash supabase/tests/database/benchmark_catalog.sh /tmp/catalog-benchmark '10000 50000' 5
```

This creates and removes an isolated database cluster. Fixtures include 200
publishers, five citations and one archive per paper, 1% blocked papers, and
selective (1%) and broad (20%) text queries. It measures sequential requests
through local PostgREST using one warmup and five alternating-order samples.
JSONL output contains each sample, median, and maximum. These are warm local
HTTP timings, including database work and serialization; WAN latency and
Worker caching are excluded. Old/new result IDs are checked for equal-sort
queries; relevance has no equivalent in the old implementation.

`run.sh` creates a throwaway cluster on a random port with Supabase-like roles
(`anon`, `authenticated`, `service_role`, `authenticator`) and default
privileges that grant everything to API roles, so migrations must revoke
explicitly. It then:

1. applies `migrations/` and checks that `schemas/` produce an identical
   `pg_dump --schema-only` (plus seeded settings);
2. runs each `tests/database/sql/*.sql` in a fresh clone of the migrated
   database (plain SQL assertions; helpers in `helpers.sql`);
3. checks `FOR UPDATE SKIP LOCKED` and revocation/admission serialization with
   concurrent sessions;
4. checks that every protocol scenario in `fixtures/scenarios.json` has a test
   in `sql/020_scenarios.sql`;
5. starts PostgREST and runs `rest_test.py` against the catalog and Worker API.

`fixtures/` holds byte-exact copies of `minimal-baseline` (manifest,
signature, `sci.json`) and `revocation-valid` from
`sciscape/sci/protocol/test-vectors/0.1`, and the scenario cases from its
`catalog.json`. Set `SCI_TEST_VECTORS=/path/to/test-vectors/0.1` to also check
that the copy lists every upstream scenario.

## Run the Edge Function tests

Requirements: Deno 2 plus the PostgreSQL binaries above. See
[functions/README.md](functions/README.md).

```sh
(cd supabase/functions && deno task check && deno task lint && deno task fmt:check && deno task test)
```

## Change the schema

Follow [docs/data.md#migration-rules](../docs/data.md#migration-rules):
edit `schemas/`, add a new timestamped migration, run the tests. Never edit an
applied migration.

## Local development

```sh
supabase start          # applies migrations/ to the local stack
supabase db diff -f add_something   # generate a migration from schemas/
supabase functions serve --env-file supabase/functions/.env
```

`supabase/functions/.env` is git-ignored and holds `SCISCAPE_GATEWAY_SECRET`
and `SCISCAPE_CRON_SECRET` for local runs.

## Edge Functions and the database

- Functions connect directly with `SUPABASE_DB_URL` and wrap each call in
  `BEGIN; SET LOCAL ROLE service_role; SELECT sciscape_private.<fn>(...); COMMIT;`.
  `service_role` can execute contract functions but cannot read tables.
- Clients are anonymous and requests arrive through the Cloudflare Worker, so
  every function has `verify_jwt = false`. Public functions require
  `X-Sciscape-Gateway-Secret` (constant-time compare with
  `SCISCAPE_GATEWAY_SECRET`) and read the client IP only from
  `X-Sciscape-Client-IP`. Scheduled functions (`timestamp-jobs`,
  `source-recheck`) require `X-Sciscape-Cron-Secret` instead; Supabase Cron
  calls them (see `ops/deploy/cron.sql`).
- The private schema is never exposed through PostgREST. The API exposes
  `sciscape_catalog_v1` (views) and `sciscape_worker_v1` (read-only lookups),
  both to `anon`.

## Operators

Grant `sciscape_operator` to a named login role, then:

```sql
set role sciscape_operator;
select sciscape_private.block('key', '<x>', 'reason', 'operator name');
select sciscape_private.block('domain_pattern', '*.example.com', 'reason', 'operator name');
select sciscape_private.clear_block('key', '<x>', 'reason', 'operator name');
select * from sciscape_private.active_blocks;
select sciscape_private.review_report('<report uuid>', 'resolved', 'decision', 'operator name');
update sciscape_private.settings set value = '8', updated_at = now() where key = '...';
```

After a block change the Worker sees a new `cache_versions().moderation_event_id`
and must not serve cached pages that expose the blocked publication.
