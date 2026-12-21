# Sciscape credential register

**Never put credential values here, in Git, in chat, or in screenshots.** This is
an inventory of names and responsibilities, not a password store. The owner
creates/copies each token directly into GitHub. Keep a recovery copy in the
owner's password manager if desired; GitHub secrets cannot be read back.

## Where to put them

[GitHub → sciscape → production environment](https://github.com/sciscape/sciscape/settings/environments/26663340412/edit)
→ **Environment secrets → Add environment secret**. Use the exact name below.
The environment allows deployments from `main` only. Its account, zone, and
organization IDs are already configured as non-secret variables. Production uses
the separate Supabase project `sciscape-production` (`afmvmcjlepvwizmxbnik`, Micro,
`us-east-1`), created on 2026-11-08 (Pacific). Its project reference and session
pooler `aws-0-us-east-1.pooler.supabase.com` are configured in GitHub; the public
anon key is stored as `SUPABASE_ANON_KEY`.

## Tokens

| Provider label | GitHub secret | What it does | Scope / expiry | Status |
| --- | --- | --- | --- | --- |
| Sciscape Terraform bootstrap | `SUPABASE_ACCESS_TOKEN` (previous value) | Created the separate Supabase project and configured it | SCI organization; originally expired **2026-11-15** | Replaced in GitHub and deleted in Supabase on 2026-11-08 (Pacific), with owner approval |
| Sciscape production deployment | `SUPABASE_ACCESS_TOKEN` | Ongoing Terraform updates and Edge Function deployments | Only `sciscape-production`; expires **2027-11-07** | Owner created and saved in GitHub on 2026-11-08 (Pacific); Terraform plan and full deployment step passed with this token |
| Sciscape production deployment | `CLOUDFLARE_API_TOKEN` | Uploads Worker/assets/secrets, attaches its domain, manages Terraform-owned DNS and checkpoint bucket | Selected Cloudflare account for Workers/R2; only sciscape.io for zone permissions; prepared expiry **2027-11-08** | Owner created and saved in GitHub on 2026-11-08 (Pacific) |
| Sciscape contact mail deployment | `CONTACT_MAIL_TOKEN` in `contact-mail` | Deploys the forwarding Worker | Workers Scripts Edit for the selected Cloudflare account, expires **2027-11-25** | Stored in GitHub on 2026-11-25 |
| Sciscape production Terraform state | `R2_STATE_ACCESS_KEY_ID` + `R2_STATE_SECRET_ACCESS_KEY` | Reads/writes Terraform state and its lock file | Object Read & Write on **sciscape-tfstate-production only**; 1-year lifetime selected | Owner created and saved both fields in GitHub on 2026-11-08 (Pacific) |

Record exact expiry dates from each provider after creation. Update this table after each token is
saved. “7 days” applies only to the broader bootstrap token: replace it with the
project-only token before expiry. Do not leave an organization-wide bootstrap
token as the permanent deployment credential.

### Supabase permissions

The prepared bootstrap token is scoped to **SCI**, with:

| Permission shown in Supabase | Level | Why |
| --- | --- | --- |
| Organization Projects | Read-write | Create `sciscape-production` |
| Project Settings | Read-write | Terraform project metadata and required Auth configuration permission |
| API Keys | Read | Terraform reads whether legacy keys are enabled; no API-key secret values |
| Auth Config | Read-write | Disable signups for this service |
| Data API Config | Read-write | Expose only the intended PostgREST schemas |
| Edge Functions | Read-write | Deploy the six backend functions |
| Edge Function Secrets | Read-write | Configure gateway/cron secrets |
| Add-ons | Read | Terraform reads compute size |

**API Key Secrets is None.** Add-ons write access is not needed to create Micro:
the pinned provider supplies the desired compute size in project creation.
Changing compute size later needs Add-ons Read-write; grant it explicitly only
when that change is wanted. Other permissions remain None.

The ongoing token uses resource access **Project → SCI → sciscape-production**,
retaining the project permissions above and omitting Organization Projects.
The CLI may request an additional project-specific read
permission for connection/branch discovery; inspect the actual error before
adding one. Database migrations authenticate with the database password, not a
PAT database-write grant. Retrieve the public anon key in the dashboard manually.

[Supabase token settings](https://supabase.com/dashboard/account/tokens) ·
[Official scope documentation](https://supabase.com/docs/guides/platform/personal-access-tokens)

### Cloudflare permissions

Prepare a token limited to the account containing sciscape.io:

- Account: **Workers Scripts Edit**, **Workers R2 Storage Edit**,
  **Account Settings Read**.
- Zone, limited to **sciscape.io**: **Workers Routes Edit**, **DNS Edit**, **Zone Read**.

Workers and R2 permissions are account-wide, not scoped to one Worker. Zone
permissions must not include the other domains. The private `sciscape-tfstate-production` bucket was created on 2026-11-08
(Pacific), with public access disabled. The R2 **state object** token is
separate and restricted to the state bucket. Do not use the Global API Key.

[Cloudflare token settings](https://dash.cloudflare.com/profile/api-tokens)

The separate **skills** GitHub environment holds the sciscape bot GitHub App's
client ID (variable `SCISCAPE_BOT_CLIENT_ID`) and private key (secret
`SCISCAPE_BOT_PRIVATE_KEY`). Deploy uses it to start the sci plugin's live checks
in sciscape/skills. Install the App on sciscape/skills only, with Contents and
Pull requests read and write; the same App opens fixture refresh pull requests
there. Private keys do not expire; rotate by generating a new key in the App
settings, saving it, then deleting the old key. Restrict the environment to `main`.

The separate **contact-mail** GitHub environment holds the contact Worker token and
recipient list. See the [mail credential scopes and setup](../infra/README.md#contact-email).

## Other secrets (not deployment API tokens)

| GitHub secret | Purpose | Also used/stored in |
| --- | --- | --- |
| `SUPABASE_DB_PASSWORD` | Initial and current Postgres administrator password | Supabase database; Terraform state contains initial creation value |
| `SUPABASE_ANON_KEY` | Public client key for read-only catalog access; not the service-role key | Cloudflare Worker binding |
| `SCISCAPE_GATEWAY_SECRET` | Authenticates Worker → Supabase Edge Functions | Same value in Worker and Supabase function secrets; Terraform state |
| `SCISCAPE_CRON_SECRET` | Authenticates database cron → Supabase Edge Functions | Same value in functions and database Vault; Terraform state |

The non-secret variable `SUPABASE_DB_HOST` holds the new project's session-pooler
hostname. Deploy constructs its connection URL in memory from that host, project
ref, and `SUPABASE_DB_PASSWORD`; no second copy of the password is needed in a
`DATABASE_URL` GitHub secret. Local operators can still provide a full URL.

Use independent random values for password, gateway, and cron. The browser
reader never receives the gateway or cron secret. R2 state is private because
it contains sensitive Terraform resource values, including these shared secrets.

## Replace or remove a credential

- **Supabase PAT:** create its replacement with the same intended project scope,
  update `SUPABASE_ACCESS_TOKEN` in production, verify an Infrastructure plan and
  full Deploy, then revoke the old token. This does not require rotating the
  database password or the gateway/cron secrets.
- **Cloudflare API token:** replace `CLOUDFLARE_API_TOKEN`, verify plan and Deploy,
  then revoke the old token. Revocation alone stops deployments, not the website.
- **R2 state credentials:** replace both `R2_STATE_*` secrets, verify an
  Infrastructure plan can read/lock state, then revoke the old pair. Do not delete
  the state bucket. Losing state access blocks Terraform management.
- **Database password:** change it in Supabase, update `SUPABASE_DB_PASSWORD`
  in GitHub (and any full connection URLs kept separately for local operations). API-token rotation is unrelated.
- **Gateway/cron secret:** update the matching GitHub secret, apply Infrastructure
  to update function secrets, then run Deploy `all` to update the Worker/Vault.
  Coordinate this sequence because requests/jobs may fail during the mismatch.
- **Anon key:** update `SUPABASE_ANON_KEY` and deploy the Worker after changing it
  in Supabase. Never substitute the service-role key.

Record creation date, exact expiry, last successful rotation, and revocation
status here after changes. Expired API tokens stop future deployment jobs; they
normally do not stop already-running Workers/functions. Shared-secret or database
password mismatches can affect live requests, so test those changes promptly.
