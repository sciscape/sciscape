# Edge Functions

Supabase Edge Functions for submissions, verification, reports, and scheduled
workers. Behavior is specified in [DESIGN.md](../../DESIGN.md); the database
contract they call is in [docs/data.md](../../docs/data.md).

| Function | Route (via the Worker) | Auth | Purpose |
| --- | --- | --- | --- |
| `submit-publication` | `POST /api/submit/publication` | gateway | SCI §8.1.4 submission: verify, register locations, admit |
| `submit-key-revocation` | `POST /api/submit/key_revocation` | gateway | §6.7 revocation (multipart), optional §6.8 proofs |
| `submit-timestamp` | `POST /api/submit/timestamp` | gateway | §6.8 proofs for an admitted publication (multipart) |
| `submit-rating` | `POST /api/submit/rating` | gateway + signed rating | Verify editorial ratings and check key and rubric grants at admission |
| `submit-vote` | `POST /api/submit/vote` | gateway | Verify signed key votes, domain evidence, and revisions |
| `submit-report` | `POST /api/submit/report` | gateway | Mirror-failure and content reports (202) |
| `timestamp-jobs` | Supabase Cron, every minute | cron | §6.5 RFC 3161 acquisition from Open TSA, paced 1 req/s globally |
| `source-recheck` | Supabase Cron, every 5 min | cron | Recheck registered locations (§6.1 + §6.4) and that lapsed claims are still hosted |

```text
functions/
├── deno.json, deno.lock     # imports, lint/fmt, tasks (tests live in ../tests/functions)
├── <function>/index.ts      # Deno.serve(createHandler(productionDeps))
├── <function>/handler.ts    # exported handler; tests call it with injected Deps
└── _shared/
    ├── sci/                 # vendored SCI library (ops/vendor/sync-sci.sh; do not edit)
    ├── sci.ts               # typed re-export of sci/sci.bundle.js
    ├── http.ts              # auth, client IP, CORS, error envelope, strict JSON, body limits
    ├── multipart.ts         # strict multipart parser (exact bytes, duplicates refused)
    ├── db.ts                # postgres.js client: one transaction per contract call as service_role
    ├── fetch_guard.ts, ip.ts# outbound policy (HTTPS, DNS-checked public destinations, redirects)
    ├── retrieval.ts         # per-descriptor verification and failure classification; claim checks
    ├── association.ts, psl.ts, psl/   # qualifying associations; vendored PSL ICANN section
    ├── timestamps.ts        # §6.8 checks and bounded retention
    ├── tsa/                 # Pinned timestamp authority certificates and RFC 3161 request encoder
    ├── policy.ts            # POLICY_VERSION, limits, verification budget
    └── config.ts            # env -> Config, production Deps
```

## Secrets and environment

| Name | Required | Meaning |
| --- | --- | --- |
| `SUPABASE_DB_URL` | yes (platform) | Direct or transaction-pooler URL; calls run as `SET LOCAL ROLE service_role` |
| `SCISCAPE_GATEWAY_SECRET` | yes | Worker → public functions (`X-Sciscape-Gateway-Secret`) |
| `SCISCAPE_CRON_SECRET` | yes | Supabase Cron → scheduled functions (`X-Sciscape-Cron-Secret`) |
| `SCISCAPE_PUBLIC_URL` | no | Origin for `publication_url` (default `https://sciscape.io`) |
| `SCISCAPE_TIMESTAMP_TRUST_ANCHORS` | no | PEM trust anchors (default: bundled Open TSA timestamping CA and FreeTSA CA) |
| `SCISCAPE_TIMESTAMP_INTERMEDIATES` | no | PEM intermediates (the default trust policy also loads the bundled Open TSA intermediate) |
| `SCISCAPE_TIMESTAMP_CRLS` | no | PEM CRLs |
| `SCISCAPE_TIMESTAMP_REVOCATION_POLICY` | no | `require_current_crl`, `crl_if_available` (default), or `none` |

A missing gateway or cron secret fails closed (`503`). The TSA URL and pacing
bucket come from `sciscape_private.settings.timestamp_authority`.

External verifiers need the Open TSA timestamping CA and issuing intermediate
listed in `/api/policy` for Open TSA proofs. The token contains the signing
certificate. For example, with those two CA files downloaded as `tsa-root.crt`
and `intermediate.crt`:

```sh
openssl ts -verify -partial_chain -in manifest.json.sig.tsr -data manifest.json.sig \
  -CAfile tsa-root.crt -untrusted intermediate.crt
```

## Behavior notes

- Client IP comes only from `X-Sciscape-Client-IP`; forwarding headers are ignored.
- Rate limits are taken before any network verification (`submit:`, `revocation:`,
  `timestamp:` buckets use `settings.submissions`; `report:` uses `settings.reports`).
- Outbound requests: HTTPS only; every A/AAAA answer must be public (private,
  loopback, link-local/metadata, CGNAT, multicast, documentation, NAT64/6to4
  refused) on every redirect hop (max 5); only `Range`/`Accept`/`Content-Type`
  headers are forwarded; 30 s per request; 150 s per submission (lock TTL 180 s).
  Domain claims refuse redirects. Residual risk: fetch re-resolves the host after
  the check (no address pinning API with TLS SNI in Deno).
- Verification budget is the §2.1 baseline (64 MiB ZIP); the manifest sizes are
  checked against the baseline before any payload is downloaded.
- Location statuses: transport errors, 5xx, 408, 429 → `unreachable`; other 4xx
  → `missing`; content or blocked-destination failures → `invalid`.
- Reusable associations checked more than 7 days ago are retrieved again; a
  definitive failure (missing or invalid claim) calls `record_account_check_failure`.
- Only the manifest, signature, and `sci.json` reach the database; publication
  bytes and contents are never logged.

## Develop and test

```sh
cd supabase/functions
deno task check        # type-check functions and tests
deno task lint
deno task fmt:check
deno task test         # unit + integration (throwaway PostgreSQL 17 via tests/database/lib.sh)
../tests/functions/run.sh --unit   # without a database
```

Integration tests clone the migrated template database per test, serve fixture
bundles, claims, and a fake TSA from a local HTTP server, and run the production
fetch guard with a stub resolver. Fixtures are byte-exact corpus copies
(`../tests/functions/fixtures/README.md`).

Refresh vendored data: `deno run --allow-net --allow-read --allow-write
_shared/psl/update.ts` (PSL ICANN section). The FreeTSA CA is pinned by SHA-256
`2151b611…e044438`; a unit test checks both copies.
