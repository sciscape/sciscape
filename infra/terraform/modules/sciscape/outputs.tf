output "supabase_project_ref" {
  description = "Supabase project ref (used by ops/deploy)."
  value       = supabase_project.this.id
}

output "supabase_url" {
  description = "Supabase API URL. The Worker forwards /api/catalog/* to <url>/rest/v1/."
  value       = "https://${supabase_project.this.id}.supabase.co"
}

output "hostnames" {
  description = "Worker custom domains."
  value       = [for d in cloudflare_workers_custom_domain.this : d.hostname]
}

output "checkpoint_bucket" {
  description = "Private R2 bucket for checkpoints, or null."
  value       = var.checkpoint_bucket_enabled ? cloudflare_r2_bucket.checkpoints[0].name : null
}
