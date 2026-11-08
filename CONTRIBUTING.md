# Development and validation

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
node ops/deploy/build-edge.mjs
npm audit --omit=dev
```

Unit tests require no provider account. Full integration tests use an **isolated,
disposable** PostgreSQL 17 database and truncate their test tables. Never point
`TEST_DATABASE_URL` at production.

```sh
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -c 'create role anon; create role authenticated;'
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/202611070001_initial.sql
psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/database/invariants.sql
TEST_DATABASE_URL="$TEST_DATABASE_URL" npm test
```

The companion `sci-dev` checkout supplies `protocol/test-vectors/0.1`, next to this
repository. To use a different location, set `SCI_CORPUS`. Tests exercise actual
SQL transactions, not just a mocked catalog. CI supplies its own PostgreSQL service.

Update the shared library by building `sci-dev/typescript`, running `npm pack`, and
replacing `vendor/sci-protocol.tgz`. Then explicitly reinstall that tarball to update
its lockfile integrity. Record the SCI source commit in `vendor/SOURCE.md`.

Before deployment, run `terraform init -backend=false` and `terraform validate` in
`infra/terraform`, and rehearse backup/restore against a second empty database.
Do not include credentials, database archives, generated Edge bundles or Terraform
state in Git. The source protocol corpus contains intentionally public test keys.

Keep one backend operation folder per operation as specified in PLAN.md. Shared
helpers own protocol-independent infrastructure; use @sci/protocol for byte rules.
Run native Deno source checking as well as the bundler and Node TypeScript checks:

```sh
deno check --node-modules-dir=manual --no-lock supabase/functions/api/main.ts
```

See [PLAN-AUDIT.md](PLAN-AUDIT.md) before claiming a plan requirement complete.
