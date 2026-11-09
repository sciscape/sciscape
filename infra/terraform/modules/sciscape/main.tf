locals {
  # Must match supabase/config.toml [api].
  api_schemas = ["sciscape_catalog_v1", "sciscape_worker_v1"]
}

# --- Supabase ----------------------------------------------------------------

resource "supabase_project" "this" {
  organization_id   = var.supabase_organization_id
  name              = var.supabase_project_name
  database_password = var.database_password
  region            = var.supabase_region
  instance_size     = var.supabase_instance_size

  lifecycle {
    prevent_destroy = true
    # Password rotation happens in the dashboard; Terraform only sets the initial value.
    ignore_changes = [database_password]
  }
}

resource "supabase_settings" "this" {
  project_ref = supabase_project.this.id

  # PostgREST: expose only the public catalog and the Worker lookup API.
  api = jsonencode({
    db_schema            = join(",", local.api_schemas)
    db_extra_search_path = "public,extensions"
    max_rows             = var.api_max_rows
  })

  # Sciscape has no user accounts.
  auth = jsonencode({
    disable_signup = true
  })
}

resource "supabase_edge_function_secrets" "this" {
  project_ref = supabase_project.this.id

  secrets = [
    {
      name  = "SCISCAPE_GATEWAY_SECRET"
      value = var.gateway_secret
    },
    {
      name  = "SCISCAPE_CRON_SECRET"
      value = var.cron_secret
    },
    {
      name  = "SCISCAPE_ENVIRONMENT"
      value = var.environment
    },
  ]
}

# --- Cloudflare -----------------------------------------------------------------

# The Worker script is uploaded by wrangler; custom domains attach to it by name.
# Bootstrap with no hostnames, then upload the Worker before attaching domains.
resource "cloudflare_workers_custom_domain" "this" {
  for_each = toset(var.hostnames)

  account_id = var.cloudflare_account_id
  zone_id    = var.cloudflare_zone_id
  hostname   = each.value
  service    = var.worker_name
}

resource "cloudflare_r2_bucket" "checkpoints" {
  count = var.checkpoint_bucket_enabled ? 1 : 0

  account_id = var.cloudflare_account_id
  name       = "sciscape-checkpoints-${var.environment}"
  location   = var.checkpoint_bucket_location

  lifecycle {
    prevent_destroy = true
  }
}

# Zone-apex records. sciscape.io sends no mail.
resource "cloudflare_dns_record" "spf" {
  count = var.manage_zone_records ? 1 : 0

  zone_id = var.cloudflare_zone_id
  name    = "sciscape.io"
  type    = "TXT"
  content = "\"v=spf1 -all\""
  ttl     = 3600
  comment = "Managed by Terraform: no mail"
}

resource "cloudflare_dns_record" "dmarc" {
  count = var.manage_zone_records ? 1 : 0

  zone_id = var.cloudflare_zone_id
  name    = "_dmarc.sciscape.io"
  type    = "TXT"
  content = "\"v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s\""
  ttl     = 3600
  comment = "Managed by Terraform: no mail"
}

resource "cloudflare_dns_record" "null_mx" {
  count = var.manage_zone_records ? 1 : 0

  zone_id  = var.cloudflare_zone_id
  name     = "sciscape.io"
  type     = "MX"
  content  = "."
  priority = 0
  ttl      = 3600
  comment  = "Managed by Terraform: RFC 7505 null MX"
}
