# Deploying Sciscape

Production is `sciscape.io` on Cloudflare Workers and a **separate Supabase Micro
project** (`sciscape-production`) in the existing SCI organization. No test
project is needed for the initial launch. SQL, function, and browser checks run
in GitHub Actions without a paid staging project.

Terraform attaches both `sciscape.io` and `www.sciscape.io` to the production
Worker. The Worker permanently redirects `www` to HTTPS on `sciscape.io` with
status 308, preserving the path, query string, and request method. All paths,
including static assets, run through the Worker before asset lookup so the
alias behaves consistently. Deploy the Worker before applying a new alias.

## Routine changes

- **UI:** PR → Checks → merge → Checks on main → Deploy → release smoke checks.
  Only the Worker and assets are published. No database or Terraform apply.
- **Backend:** the same process also applies migrations, deploys functions, and
  updates cron before publishing the Worker. Keep migrations compatible with the
  previous code; a multi-service release is not atomic.
- **Contact email:** Merging changes under `infra/email/` deploys the forwarding Worker. Enable inbound mail once in Cloudflare after all team inboxes are verified. See [contact email](../infra/README.md#contact-email).
- **Infrastructure:** PR → merge → manually run Infrastructure with `plan`,
  inspect the plan, then run `apply` for that same main commit. Apply makes a
  fresh plan, so inspect its output as well. Keep “Attach sciscape.io and www.sciscape.io” enabled
  after bootstrap. The database and checkpoint bucket cannot be destroyed by
  Terraform without removing their protection in code.

Deploy only runs after successful Checks on the current main commit. Automatic
releases are opt-in via the repository variable `SCISCAPE_AUTO_DEPLOY=true`.
A manual Deploy can choose `auto` or `all`; both require passing Checks.
Releases compare against the last successful run whose release smoke step
actually executed. Skipped/failed runs are not a deployment baseline. Missing or
non-ancestor history triggers a full release, so intervening backend changes
are not lost when a later PR only changes the UI.

After a verified release that changes what the sci plugin
([sciscape/skills](https://github.com/sciscape/skills)) reads from the site,
Deploy starts that plugin's Live site checks. Watched files are
`web/content/*.md`, `web/src/routes/agents.ts`, `web/src/routes/publication.ts`,
and `web/src/html/contribution.ts`.
The checks open an issue or a fixture refresh pull request in sciscape/skills;
they never fail the release. The `notify-skills` job uses the **skills** GitHub
environment. Its variable `SCISCAPE_BOT_CLIENT_ID` and secret
`SCISCAPE_BOT_PRIVATE_KEY` belong to the sciscape bot GitHub App, installed on
sciscape/skills only with Contents and Pull requests read and write. Until the
variable is set, Deploy skips the notification with a warning.

Infrastructure and releases share a concurrency group. Avoid running local
cloud deploys while either workflow is active. Terraform also locks remote state.

## Credentials and GitHub configuration

The [credential register](credentials.md) records purposes, permissions, storage,
expiry, and rotation steps without recording token values. The owner can create
tokens and paste them directly into GitHub; the agent checks names, not values.

Create the GitHub environment **production**. All secrets stay in that environment
and the operator's secret store, never in Git. Restrict environment deployment
branches to `main` where the GitHub plan supports it. Workflow guards enforce
main even without environment protection. Use a Cloudflare token limited to the
Sciscape account/zone (Workers Scripts edit, account settings read as required
by Wrangler, Workers Routes edit, DNS edit, Zone read, and R2 storage edit for
Terraform). Use a Supabase access token with access to the SCI organization.
R2 S3 state credentials are separate from the Cloudflare API token.

| Environment variables (not secret) | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Account containing sciscape.io |
| `CLOUDFLARE_ZONE_ID` | sciscape.io zone ID |
| `SUPABASE_ORGANIZATION_ID` | SCI organization slug (`xdfboiossyngmsadwjvb`) |
| `SUPABASE_PROJECT_REF` | Terraform's new project output, after bootstrap |
| `SUPABASE_DB_HOST` | New project's session-pooler hostname from Connect → Session pooler |

| Environment secrets | Purpose |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Terraform and Wrangler |
| `SUPABASE_ACCESS_TOKEN` | Terraform and Supabase CLI |
| `SUPABASE_DB_PASSWORD` | New project's initial/current Postgres password |
| `SUPABASE_ANON_KEY` | New project's public anon key for PostgREST, **not** the service-role key |
| `SCISCAPE_GATEWAY_SECRET` | Same random secret in Supabase functions and Worker |
| `SCISCAPE_CRON_SECRET` | Same random secret in functions and database Vault |
| `R2_STATE_ACCESS_KEY_ID` | S3 access key scoped to the production state bucket |
| `R2_STATE_SECRET_ACCESS_KEY` | Corresponding S3 secret |

Generate independent strong random database/gateway/cron secrets. Preserve them
in the operator's secret store. Terraform uses the same secret values as Deploy;
do not generate new ones on every run. Database password rotation is managed
through Supabase, then reflected in `SUPABASE_DB_PASSWORD`.
Use the dashboard's **session pooler hostname** (port 5432) for
`SUPABASE_DB_HOST`: hosted GitHub runners may not reach the direct database's
IPv6-only address. The script builds the password-bearing URL in memory from
that hostname, project ref, and password, encodes special characters, and requires
TLS. Do not use the transaction pooler. Local operators may still supply a full
`DATABASE_URL` instead.

## Bootstrap production

1. Create the private R2 state bucket `sciscape-tfstate-production` and its S3
   credentials. Terraform owns the optional checkpoint bucket but cannot create
   its own state backend. State holds sensitive values; no public access.
2. Merge the deployment changes. Configure the GitHub production environment
   with account/org IDs and the credentials above, except project ref, anon key,
   and session-pooler hostname (those only exist after the project is created). Leave
   `SCISCAPE_AUTO_DEPLOY` unset.
3. Run **Infrastructure → plan**, with **Attach sciscape.io disabled**. Verify it
   creates `sciscape-production` on Micro in `us-east-1`, not a second `sci` or a
   test project. Then run **Infrastructure → apply**, still with attachment off.
4. Copy the new `supabase_project_ref` output to the GitHub environment variable.
   Obtain its anon key and session-pooler hostname from Supabase; store the
   anon key as a secret and the hostname as `SUPABASE_DB_HOST`. Do not reuse the existing SCI project's
   URL or keys.
5. Run **Deploy**, with **bootstrap enabled**. This forces a full code upload,
   without public smoke checks while DNS is unattached. No local secrets file is
   needed. The run summary explains the next step; this upload is not treated as
   a successfully verified release by incremental deployment selection.

   The deploy script derives `SUPABASE_URL` from the project reference and uploads
   Worker secrets with the code, including on its first deployment. Functions
   deploy via the API without Docker. Cron setup enables pg_cron, pg_net, and Vault.
6. Run **Infrastructure → plan**, then **apply**, with **Attach sciscape.io on**.
   The existing Worker can now receive the custom domain. No workers.dev domain
   is enabled. Retain `attach_domains=true` in any local Terraform configuration.
7. Run **Deploy → all**, with **bootstrap disabled**, to establish the first CI release and check HTTPS,
   the actual deployed commit, database reads, discovery, home, and reader.
   Exercise one real publication submission and its reader manually before
   announcing launch; the read-only smoke check does not prove every write flow.
8. Set repository variable **`SCISCAPE_AUTO_DEPLOY=true`**. Subsequent merges
   deploy automatically. Check Supabase cron history and configure backups before
   relying on the catalog: see [operations](../ops/README.md). This workflow does
   not yet schedule off-provider backups or perform a hosted restore drill.

The Infrastructure workflow creates a plan in the ephemeral runner, applies
that plan when requested, and deletes it. It never publishes secret-bearing
state/plan artifacts. For local Terraform use the environment root's
`backend.hcl.example` and `terraform.tfvars.example`, with secrets in environment
variables. Terraform >=1.10 is required for S3 state locking; CI pins 1.17.1.

## Failure and rollback

Automatic releases use the successful `Checks` completion event for a push to
`main` in this repository. Manual releases look up completed, successful
`Checks` for the exact commit on `main`. Both paths require that commit to still
be the tip of `main` when the release starts.

Failed deploys remain failed even if some services updated; the next automatic
release includes all changes since the last fully successful one. Inspect logs
and retry **Deploy → all** after correcting configuration. Do not reset database
migration history or automatically run down migrations. Prefer a revert/fix PR
with compatible code. An emergency Worker rollback may be done in Cloudflare,
but follow it with a checked fix/revert and a full release before relying on
incremental deployment selection again.

The `/api/version` endpoint reports only the running commit and is not a database
health check. The release smoke script separately reads the public catalog.
Terraform does not import or modify the existing SCI Supabase project.
