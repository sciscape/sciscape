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
| Inbound mail MX, SPF and DKIM records | Cloudflare Email Routing, enabled by production Terraform |
| Contact Worker and `hi@sciscape.io` routing rule | Production Terraform (`contact.tf` and `infra/email/worker.mjs`) |
| Worker custom domains (`sciscape.io`, `test.sciscape.io`) and their DNS records | Terraform |
| Worker code, `wrangler.jsonc` vars, static assets, Worker secrets `SCISCAPE_GATEWAY_SECRET` and `SUPABASE_ANON_KEY` | Deploy tool (`ops/deploy`, wrangler). Cloudflare provider v5 has no standalone Worker secret resource, and owning secrets in Terraform would make Terraform own the script. |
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

`hi@sciscape.io` forwards to the team inboxes in the production environment secret
`SCISCAPE_CONTACT_INBOXES`, a JSON object such as `{"teammate":"name@example.com"}`.
The Cloudflare deployment token needs account-level **Email Routing Addresses Write**
and **Workers Scripts Write**, and zone-level **Zone Settings Write**, **Email Routing
Rules Write** and **DNS Write**.

Merging a contact Worker or `contact.tf` change to `main` runs **Infrastructure → contact**.
Terraform registers each destination, uploads the Worker, retires the legacy no-mail
records, enables Email Routing and attaches the exact-address rule. Each owner must
click Cloudflare’s verification link before their inbox can receive mail. Once both
are verified, send a test from a third address and check both inboxes.

To change the team, update the secret and run **Infrastructure → contact** on `main`.
This also retries an interrupted rollout.

The Worker waits for every forward and reports a failure if any copy fails.
Retrying after a partial delivery can send another copy to an inbox that already received it.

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
