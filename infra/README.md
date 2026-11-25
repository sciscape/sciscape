# Infrastructure

Terraform for Cloudflare and Supabase. Production and test are separate root
modules with separate state, sharing `terraform/modules/sciscape`.

```text
infra/terraform/
├── modules/sciscape/          # Supabase project + settings + function secrets,
│                              # Worker custom domains, R2 checkpoint bucket, zone records
└── environments/
    ├── production/            # sciscape.io, owns zone-apex DNS records
    └── test/                  # test.sciscape.io
```

Provider versions are pinned (`cloudflare/cloudflare 5.28.1`,
`supabase/supabase 1.11.1`) and each environment commits its
`.terraform.lock.hcl` with hashes for linux and darwin (amd64, arm64).

## Ownership

Each resource and setting has exactly one owner.

| Resource or setting | Owner |
| --- | --- |
| Cloudflare account, `sciscape.io` zone, registrar | Manual (account setup); Terraform reads the zone ID |
| Domain DMARC policy | Terraform, production root only |
| Inbound mail DNS records, destination verification and the `hi@sciscape.io` rule | Cloudflare Email Routing dashboard |
| Contact Worker | Wrangler (`infra/email/wrangler.jsonc`) |
| Worker custom domains (`sciscape.io`, `test.sciscape.io`) and their DNS records | Terraform |
| Website Worker code, `wrangler.jsonc` vars, static assets, Worker secrets `SCISCAPE_GATEWAY_SECRET` and `SUPABASE_ANON_KEY` | Deploy tool (`ops/deploy`, wrangler). Cloudflare provider v5 has no standalone Worker secret resource, and owning secrets in Terraform would make Terraform own the script. |
| R2 bucket `sciscape-checkpoints-<env>` | Terraform |
| R2 Terraform state buckets and their API tokens | Manual bootstrap (one-time) |
| Supabase project, compute size, region | Terraform |
| PostgREST exposed schemas, extra search path, max rows; auth signups off | Terraform (`supabase_settings`); `supabase/config.toml` mirrors them for local runs only |
| Edge Function secrets `SCISCAPE_GATEWAY_SECRET`, `SCISCAPE_CRON_SECRET`, `SCISCAPE_ENVIRONMENT` | Terraform (`supabase_edge_function_secrets`) |
| Database roles, schemas, tables, functions, grants, RLS, settings rows | Migrations (`supabase/migrations`) |
| Edge Function code and `verify_jwt` | Deploy tool (`supabase functions deploy` with `config.toml`) |
| Supabase Cron schedules and their Vault secrets | Deploy tool (`ops/deploy/cron.sql`) |
| Database password rotation | Supabase dashboard (Terraform ignores changes after creation) |

The gateway secret has one source of truth: the operator's secret store. It is
passed to Terraform as `TF_VAR_gateway_secret` (Supabase side) and to the deploy
tool as `SCISCAPE_GATEWAY_SECRET` (Worker side). Rotate both together.

## First-time setup

Start with **production only**: a dedicated `sciscape-production` Supabase Micro
project in the SCI organization. The test root is optional and creates a
separately billed project if applied. Do not import the existing SCI project.

Follow [the deployment runbook](../docs/deployment.md) for account credentials,
GitHub environments, first deployment, and subsequent releases. Terraform first
creates the project with `attach_domains=false`; after the Worker upload, apply
with `attach_domains=true` and keep that value in subsequent applies. This avoids
the circular dependency between an existing Worker and its Supabase project.

`supabase_project` and the checkpoint bucket have `prevent_destroy`. Terraform
state contains credentials: keep the R2 state bucket private and never upload
plans as public CI artifacts.

## Contact email

The **Contact mail** workflow deploys the `sciscape-contact` Worker when changes
to `infra/email/` or the workflow reach `main`. It can also be run manually on
`main` after a secret change. Restrict the GitHub environment `contact-mail` to
the `main` branch and configure these settings.

| Setting | Value |
| --- | --- |
| Variable `CLOUDFLARE_ACCOUNT_ID` | Account that owns sciscape.io |
| Secret `CONTACT_RECIPIENTS` | Comma-separated team inboxes |
| Secret `CONTACT_MAIL_TOKEN` | Cloudflare token with **Workers Scripts Edit** for that account |

Cloudflare grants this permission across the account, including the website Worker.
The contact job uses no Terraform state or production environment secrets.

### First activation

1. In Cloudflare **Email Routing → Destination addresses**, add each team inbox.
   Wait until all show **Verified**. Each owner can use the link Cloudflare sends.
2. Merge the PR and confirm the **Contact mail** job deployed `sciscape-contact`.
   Terraform releases ownership of the legacy mail records on its next apply
   and leaves the actual DNS records in place.
3. In Cloudflare Email Routing, onboard `sciscape.io`. Configure the exact custom
   address `hi@sciscape.io` with **Send to a Worker → sciscape-contact**. Leave the
   catch-all disabled. During DNS setup replace the apex null MX (`0 .`) and the
   old SPF record (`v=spf1 -all`) with the records Cloudflare requests. Preserve
   the domain’s DMARC policy. Confirm that routing is active and the rule is enabled.
4. Send a test to `hi@sciscape.io` from an address outside the list and confirm
   receipt in every inbox before publishing the address.

To change the team, verify any new destinations, update `CONTACT_RECIPIENTS`
and rerun **Contact mail**. The Worker waits for every forward, logs failed copies
in Workers Logs and reports an error if all forwards fail.

## Checks

```sh
cd infra/terraform
terraform fmt -recursive -check
for env in production test; do
  (cd environments/$env && terraform init -backend=false && terraform validate)
done
```

After a provider upgrade, refresh lock files for every platform:
`terraform providers lock -platform=linux_amd64 -platform=linux_arm64 -platform=darwin_arm64 -platform=darwin_amd64`.
