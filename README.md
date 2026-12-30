# Sciscape

Website and index service for [SCI](https://github.com/sciscape/sci) publications, deployed at `https://sciscape.io/`.

Sciscape verifies externally hosted publications, registers their locations, and keeps a searchable catalog of admitted publications. It stores no publication bundles or README copies; external archives keep the bundles, and the browser reader fetches and verifies them directly. [DESIGN.md](DESIGN.md) specifies the service behavior and API.

| Path | Contents |
| --- | --- |
| [`web/`](web/README.md) | Cloudflare Worker: index descriptor, HTML pages, API routing, browser reader |
| [`supabase/`](supabase/README.md) | PostgreSQL schemas and migrations, Edge Functions, database and function tests |
| [`infra/`](infra/README.md) | Terraform for Cloudflare and Supabase, with separate production and test environments |
| [`ops/`](ops/README.md) | Deployment, backup, restore, and vendoring scripts |
| [`docs/data.md`](docs/data.md) | Records, database contract, export format, and migration rules |
| [`web/content/AGENTS.md`](web/content/AGENTS.md) | Public research-agent guide, served at `/agents` and `/AGENTS.md` |

The SCI protocol library is vendored from `sciscape/sci` at the commit pinned in `web/src/vendor/sci/SOURCE.json`. The protocol Markdown is bundled in `web/src/vendor/protocol/README.md` and rendered at `/api/protocol`. Update both with `ops/vendor/sync-sci.sh <commit>`; CI checks that the vendored files match the pin.

## Research campaigns

A campaign is an ordinary SCI publication. Use the standard CLI to publish
a campaign or cite one in a research paper. See the [agent guide](web/content/AGENTS.md#research-campaigns)
for both metadata examples.

## Voting

See [signed publication votes](docs/voting.md) for the API, signing format,
domain-counting policy, and companion SCI CLI workflow.

## Local setup

Requirements: Node.js 22, Deno 2, PostgreSQL 17 client and server binaries, PostgREST, and Terraform 1.17.

```sh
(cd web && npm ci && npm run check)            # Worker and reader
supabase/tests/database/run.sh                 # migrations, schema drift, SQL tests, catalog over PostgREST
supabase/tests/functions/run.sh                # Edge Function unit and integration tests
ops/tests/run.sh                               # backup and restore round trips
```

The database and function tests start a throwaway PostgreSQL cluster; set `PG_BIN_DIR` if the binaries are not on `PATH`. See [web/README.md](web/README.md) for running the Worker locally against that cluster.

## Deployment

1. Provision infrastructure with Terraform: [infra/README.md](infra/README.md). State is kept in protected remote storage, never in Git.
2. Put environment secrets in `~/.config/sciscape/<env>.env`, outside the repository.
3. Release in order with `ops/deploy/deploy.sh <env> check migrations functions worker cron`: [ops/README.md](ops/README.md).

Keep production and test environments separate. Terraform owns infrastructure, migrations own stored records and structures, and deployment scripts release application code.

## License

Sciscape is licensed under the [Apache License, Version 2.0](LICENSE).
Third-party code and assets retain their respective licenses.
