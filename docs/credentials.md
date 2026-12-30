# Configuring credentials

Use [the deployment guide](deployment.md#credentials-and-github-configuration)
for the variable and secret names required by each deployment. Restrict the
GitHub environments that can publish changes to the `main` branch. Keep
development and production credentials separate.

| GitHub environment | Access |
| --- | --- |
| `production` | Cloudflare deployment, Supabase, Terraform state, and [database backups](../ops/README.md) |
| `contact-mail` | [Contact Worker deployment and forwarding recipients](../infra/README.md#contact-email) |
| `skills` | Optional GitHub App that starts the plugin's live checks |

## Limit access

- Use an organization-scoped Supabase token only to provision a new project.
  After provisioning, replace it with a project-scoped token and revoke the
  bootstrap token. The Worker uses the public anon key for catalog reads.
  Never give it a service-role key.
- Limit Cloudflare access to the account and zone you deploy. Use separate
  R2 credentials for Terraform state and database backups, each restricted
  to its own bucket.
- Generate independent random values for the database password, gateway
  secret, and cron secret. Store recovery copies in a password manager.

## Local development

Follow the [Worker setup instructions](../web/README.md) to create
`web/.dev.vars` using local values. Keep operator environment files outside
the checkout. Use placeholder values in shared examples.

Keep production identifiers, token inventories, expiration dates, and rotation
records in private operations documentation. Keep secret values out of Git,
issues, pull requests, screenshots, and logs. If a credential is exposed,
revoke or rotate it at the provider before cleaning up copies.
