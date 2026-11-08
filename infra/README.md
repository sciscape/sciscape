# Infrastructure

Use a **new Sciscape Supabase project** in the existing organization, in us-east-1.
The existing `sci` project belongs to the continuing legacy service. Never import
it here. Use distinct HCP Terraform workspaces `sciscape-test` and
`sciscape-production`; never select the legacy workspace.

Terraform owns Supabase projects/API exposure, the domain attachment, and optional
private R2 checkpoints. SQL migrations own database structures and grants.
Wrangler owns Worker code, static assets, runtime bindings, and its schedule.
The Supabase CLI owns Edge Function releases. No resource has two owners.

Set `TF_CLOUD_ORGANIZATION`, `TF_WORKSPACE`, `TF_TOKEN_app_terraform_io`,
`CLOUDFLARE_API_TOKEN`, `SUPABASE_ACCESS_TOKEN`, and the required `TF_VAR_*` inputs
in protected environment settings. `TF_VAR_database_password` is sensitive and
will be present in protected remote state. Never save plans, state or credentials
in Git. `.tfvars` files other than the example are ignored.

```sh
cd infra/terraform
terraform init
terraform validate
terraform plan
```

Review a plan before applying it. Start with `connect_domain=false`; provision the
new project, migrate and release the application, test the Worker preview, then
set `connect_domain=true` to attach the domain. Existing persistent resources have
`prevent_destroy`. Do not remove it to stop an environment.

Production creation incurs provider charges and is not part of pull-request CI.
Local PostgreSQL/Supabase is the initial test environment. Paid staging can be
provisioned independently when external deployment testing needs it.
