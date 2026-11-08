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
| Zone-apex DNS records (SPF `-all`, DMARC reject, null MX) | Terraform, production root only |
| Worker custom domains (`sciscape.io`, `test.sciscape.io`) and their DNS records | Terraform |
| Worker code, `wrangler.jsonc` vars, static assets, Worker secret `SCISCAPE_GATEWAY_SECRET` | Deploy tool (`ops/deploy`, wrangler). Cloudflare provider v5 has no standalone Worker secret resource, and owning secrets in Terraform would make Terraform own the script. |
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

1. Create the Cloudflare zone and two private R2 buckets for state
   (`sciscape-tfstate-production`, `sciscape-tfstate-test`), each with its own
   R2 API token. Never put state in Git.
2. Deploy the Worker once with wrangler (custom domains attach to an existing
   script): `ops/deploy/deploy.sh <env> worker`.
3. In `infra/terraform/environments/<env>`:

   ```sh
   cp backend.hcl.example backend.hcl            # fill in the account ID
   cp terraform.tfvars.example terraform.tfvars  # IDs only, no secrets
   export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # R2 state token
   export CLOUDFLARE_API_TOKEN=... SUPABASE_ACCESS_TOKEN=...
   export TF_VAR_database_password=... TF_VAR_gateway_secret=... TF_VAR_cron_secret=...
   terraform init -backend-config=backend.hcl
   terraform plan -out plan.tfplan
   terraform apply plan.tfplan
   ```

4. Apply migrations and deploy functions: `ops/deploy/deploy.sh <env> migrations functions cron`.

`supabase_project` and the checkpoint bucket have `prevent_destroy`.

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
