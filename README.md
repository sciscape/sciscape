# Sciscape

[![Checks](https://github.com/azaho/sciscape/actions/workflows/checks.yml/badge.svg)](https://github.com/azaho/sciscape/actions/workflows/checks.yml)

A catalog and reader for independently hosted SCI publications. Sciscape retains
metadata, verified source locations and evidence; archives retain publication
bundles. This is the initial **alpha**, not a live deployment or protocol release.

## Local setup

Requires Node 22, PostgreSQL 17 (or local Supabase), Python 3.12 for operations,
and the companion SCI checkout for shared fixture integration tests.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
node ops/deploy/build-edge.mjs
```

The catalog and reader follow the visual style of `sci.azaho.org`: compact white
layouts, system type, muted blue links, publication rows and a pale sidebar.

For a visual fixture preview without provider accounts:

```sh
node --import tsx ops/tests/preview.mjs
# Open http://127.0.0.1:8788
```

The local reader verifies ZIPs entirely in the browser. It makes no network requests
when a local file is opened; the user can separately request online key/timestamp
evidence. Markdown disables raw HTML and external image loads. Supporting files
are verified before display; HTML and SVG remain downloads.

## Service setup

Use a new Supabase project for Sciscape; the existing `sci` project remains the
legacy service's database. Infrastructure and Terraform state are separate.

- [Database and Edge Functions](supabase/README.md)
- [Infrastructure configuration](infra/README.md)
- [Release, backup and recovery](ops/README.md)
- [Data model](docs/data.md), [service design](DESIGN.md), [development](CONTRIBUTING.md)
- [Source provenance](SOURCE.md), [release gates](STATUS.md), [plan audit](PLAN-AUDIT.md)

Cloudflare serves the catalog, publication pages, offline reader and public API
gateway. Supabase PostgREST serves read-only catalog views. A gateway-authenticated
Edge Function verifies submissions and commits admission atomically. Durable jobs
acquire timestamp proofs independently of admission. No deployment runs on PR events.

The existing legacy service, repository, archive and banner are unchanged.
