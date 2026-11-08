# PLAN.md implementation audit

Audited against the unchanged plan in `azaho/sci-spec` at source commit
`59afe3ed3605c52a70256d5932a2a63d94b820a1`. The plan remains there. This initial
implementation does **not** yet satisfy every behavior in DESIGN.md or complete
section B's online release/deployment milestone.

| Plan requirement | State and evidence |
| --- | --- |
| §1 independent new service and repository | `sciscape` remains private. No legacy infrastructure, database, URL, repository name or banner changes. |
| §1 external publication archives | Database holds metadata, locations and evidence. No publication bundles or README copies are persisted. |
| §2 repository structure | `web`, `supabase`, `infra/terraform`, `ops`, `docs/data.md`, component tests and CI are present. |
| §2 one function folder per operation | Corrected: publication lookup/prefix, revocation lookup, publication/revocation/timestamp/report submission, and job execution each have a folder with their implementation. The small `api` adapter authenticates requests; shared service code owns only routing, bounds, rate limits and error mapping. |
| §2 shared TypeScript protocol library | Backend and browser use the same locally built, integrity-pinned package. Backend archive parsing/template expansion now uses shared protocol functions instead of a second custom implementation. |
| §2 SQL definitions and migration history | Eight subject-specific schemas and ordered migration; private tables and public read-only views; no schema rewrite added by this audit. |
| §2 infrastructure ownership | Terraform: project/API exposure/domain/optional R2; SQL migrations: schema; Wrangler: Worker/assets/bindings; Supabase CLI: Edge release. Protected remote state configuration and separate environments. No production apply performed. |
| §3 documents and provenance | DESIGN.md copied with links to public protocol; SOURCE.md and vendor/SOURCE.md pin the inputs. Historical sci-spec README now links to maintained copies. |
| §4 passing checks before merge | CI exists and is required operationally. GitHub returns HTTP 403 for branch protection on this private repository under the current account plan; automatic merge enforcement remains blocked on GitHub Pro. Visibility and billing were not changed. |
| §4 strict checks in both runtimes | Node/TypeScript checks cover all operation modules; native Deno source checks added to CI, alongside browser/Edge builds and database tests. |
| §4 runtime validation and component tests | Shared protocol validators, bounded HTTP bodies/transports, SQL transaction tests, Worker tests, native Deno check. Hosted quotas and concurrency still need validation. |
| §5B FreeTSA | Default URL and CA in design/code, durable timestamp jobs and no fallback. Database pacing covers workers sharing this database; other clients sharing the egress must be coordinated operationally. |
| §5B3 first application | Implemented initial catalog, verifier, registration, admission, revocation, moderation, timestamps and operations tooling. |
| §5B4–7 online validation and live deployment | Incomplete. No production resources or DNS have been changed. New Supabase test/production project and Cloudflare setup still required. |
| §5C campaigns | Not started; section B is incomplete. |
| §5D renames/banner | Not performed; separate explicit authorization and a live service are required. |

## Design deviations corrected in this audit

- Split the monolithic HTTP operation implementation into operation folders while
  retaining a shared bounded/authenticated gateway lifecycle.
- Added direct Deno source checking and Deno-compatible relative imports. Checking
  only a generated JavaScript bundle was insufficient to validate source imports.
- Routed backend archive descriptors/templates through the public protocol library.
- Added durable mirror-recheck jobs and repeated-report deduplication. Reports alone
  do not affect source availability; successful/failed server checks update it,
  retain catalog admission, and recover on retry. Evidence remains in private tables.
- Awaited read-operation dispatch so database errors are sanitized by the common
  handler rather than escaping its try/catch.
- Forwarded catalog range/count headers, exposed retry/pagination headers, displayed
  the selected citation period's count, added expandable abstracts and labeled
  current-at-last-check versus admission-time catalog associations.

## Requirements still incomplete

These are required by the copied design; they are not waived by calling this an
alpha. The draft PR must not be described as full completion of the plan:

- Browser selected ZIP-range retrieval, verified catalog image previews and
  browser verification/display of current account evidence.
- Full publication-page metadata/structured data, resolved citation targets and
  incoming-citation pagination. Catalog row associations are implemented; this does
  not establish full reader/page association support.
- Optional revocation timestamp validation/retention, configurable TSA policy,
  scheduled account refresh and periodic source rechecks beyond reported failures.
- Complete API response/error-schema parity and the corpus's 15 HTTP/state scenarios.
- Hosted Deno full-baseline resource/concurrency tests, provider hosting/CORS and
  second-archive workflows, alerting/retention/quota review and a protected hosted
  backup/restore rehearsal. Local PostgreSQL restoration has been exercised.
- Provisioning, deployment at sciscape.io, live demonstration and release decisions.
