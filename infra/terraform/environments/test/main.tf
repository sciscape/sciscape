module "sciscape" {
  source = "../../modules/sciscape"

  environment = "test"

  cloudflare_account_id = var.cloudflare_account_id
  cloudflare_zone_id    = var.cloudflare_zone_id
  worker_name           = "sciscape-test"
  hostnames             = var.attach_domains ? ["test.sciscape.io"] : []
  manage_zone_records   = false

  supabase_organization_id = var.supabase_organization_id
  supabase_project_name    = "sciscape-test"
  supabase_region          = var.supabase_region
  supabase_instance_size   = var.supabase_instance_size

  database_password = var.database_password
  gateway_secret    = var.gateway_secret
  cron_secret       = var.cron_secret
}
