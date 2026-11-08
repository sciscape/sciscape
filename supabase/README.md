# Database and Edge Functions

Use `supabase start` for local development or the disposable PostgreSQL workflow
in CONTRIBUTING.md. `config.toml` exposes only `sciscape_catalog_v1` to PostgREST.
Private evidence and mutation functions are never anonymous APIs.

Each operation has its own folder under `functions/`: `submit-publication`,
`submit-key-revocation`, `submit-timestamp`, `submit-report`, `publication-lookup`,
`key-revocation-lookup`, `publication-prefix` and `run-jobs`. `_shared` holds SQL
transactions, DNS-pinned transport, evidence helpers and the bounded dispatcher. `functions/api/main.ts` is the small
authenticated gateway entrypoint. Build its deployable bundle with
`node ops/deploy/build-edge.mjs`; the generated `index.ts` is ignored by Git.
The Worker supplies a private gateway secret and the platform client IP. Caller
forwarding headers are discarded. The internal jobs route is not public.

The local TypeScript package in `vendor/` is built from the companion public SCI
repository and pinned by npm integrity. It includes its Apache license and notices.
The service does not use legacy SCI source or production keys.
