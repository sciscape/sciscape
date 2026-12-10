# Contributing to Sciscape

## Ground rules

- [DESIGN.md](DESIGN.md) is the intended behavior. Change it in the same pull request as behavior changes.
- Protocol rules live in the SCI library in `sciscape/sci`, not here. Fix protocol bugs there, then re-vendor with `ops/vendor/sync-sci.sh <commit>`. Never edit `web/src/vendor/sci/` or `supabase/functions/_shared/sci/` by hand.
- Keep HTTP entry points small and put shared operations in `_shared/` or `web/src/` modules.
- Validate external files, JSON, and network responses at runtime. Outbound requests go through the fetch guard.
- Never commit secrets, Terraform state, `.tfvars`, `.dev.vars`, or database dumps.

## Database changes

Edit the subject file in `supabase/schemas/`, then add a new timestamped migration in `supabase/migrations/` that produces the same result. Never edit an applied migration. `supabase/tests/database/run.sh` fails if migrations and schemas drift. See [docs/data.md](docs/data.md#migration-rules).

## Dependency updates

Dependabot (`.github/dependabot.yml`) opens weekly grouped pull requests for the npm packages in `web/`, the pinned GitHub Actions, and the Terraform providers. Review and merge them like any other pull request.

It does not cover the following; check them by hand:

- Deno imports in `supabase/functions/deno.json`.
- The vendored browser libraries in `web/src/client/vendor/` (DOMPurify, markdown-it).
- Tool versions pinned inside `.github/workflows/` (PostgREST, Deno, Terraform, Supabase CLI).
- The vendored SCI library, updated with `ops/vendor/sync-sci.sh <commit>`.

## Checks

CI runs the same commands as [README.md](README.md#local-setup), plus `terraform fmt -check`, `terraform validate` for each environment, and `ops/vendor/sync-sci.sh --check`. All checks must pass before merge. Pull requests never trigger a deployment. After a merge, the Deploy workflow releases the commit once Checks pass on `main` if the repository variable `SCISCAPE_AUTO_DEPLOY` is `true`; otherwise a maintainer starts it manually. See [docs/deployment.md](docs/deployment.md).
