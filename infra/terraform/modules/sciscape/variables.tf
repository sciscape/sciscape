variable "environment" {
  description = "Environment name: production or test."
  type        = string

  validation {
    condition     = contains(["production", "test"], var.environment)
    error_message = "environment must be production or test."
  }
}

# Cloudflare

variable "cloudflare_account_id" {
  description = "Cloudflare account that owns the Worker and R2 bucket."
  type        = string
}

variable "cloudflare_zone_id" {
  description = "Zone ID of sciscape.io. The zone itself is created at registration, outside Terraform."
  type        = string
}

variable "worker_name" {
  description = "Worker script name. Code is deployed by wrangler (ops/deploy); Terraform only attaches hostnames."
  type        = string
}

variable "hostnames" {
  description = "Hostnames served by the Worker as custom domains (all paths)."
  type        = list(string)
}

variable "manage_zone_records" {
  description = "Manage zone-apex DNS records (no-mail SPF, DMARC, null MX). Exactly one environment owns them: production."
  type        = bool
  default     = false
}

variable "checkpoint_bucket_enabled" {
  description = "Create the private R2 bucket for optional table checkpoints."
  type        = bool
  default     = true
}

variable "checkpoint_bucket_location" {
  description = "R2 location hint (for example ENAM, WEUR)."
  type        = string
  default     = "ENAM"
}

# Supabase

variable "supabase_organization_id" {
  description = "Supabase organization slug."
  type        = string
}

variable "supabase_project_name" {
  description = "Supabase project name."
  type        = string
}

variable "supabase_region" {
  description = "Supabase region, for example us-east-1."
  type        = string
}

variable "supabase_instance_size" {
  description = "Supabase compute size, for example micro or small."
  type        = string
  default     = "micro"
}

variable "api_max_rows" {
  description = "PostgREST max rows per response."
  type        = number
  default     = 1000
}

# Secrets: declared here, supplied at apply time through TF_VAR_* from the
# operator's secret store. Never commit values. They are stored in remote state,
# which is why state lives in a protected bucket.

variable "database_password" {
  description = "Postgres password for the Supabase project."
  type        = string
  sensitive   = true
}

variable "gateway_secret" {
  description = "Shared secret the Worker sends in X-Sciscape-Gateway-Secret. Also set as the Worker secret SCISCAPE_GATEWAY_SECRET by ops/deploy."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.gateway_secret) >= 32
    error_message = "gateway_secret must be at least 32 characters."
  }
}

variable "cron_secret" {
  description = "Shared secret Supabase Cron sends to scheduled workers in X-Sciscape-Cron-Secret."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.cron_secret) >= 32
    error_message = "cron_secret must be at least 32 characters."
  }
}
