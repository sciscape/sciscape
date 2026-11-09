variable "cloudflare_account_id" {
  description = "Cloudflare account ID."
  type        = string
}

variable "cloudflare_zone_id" {
  description = "Zone ID of sciscape.io."
  type        = string
}

variable "supabase_organization_id" {
  description = "Supabase organization slug."
  type        = string
}

variable "supabase_region" {
  description = "Supabase region."
  type        = string
  default     = "us-east-1"
}

variable "supabase_instance_size" {
  description = "Supabase compute size."
  type        = string
  default     = "micro"
}

variable "database_password" {
  description = "Initial Postgres password (TF_VAR_database_password)."
  type        = string
  sensitive   = true
}

variable "gateway_secret" {
  description = "Worker-to-function shared secret (TF_VAR_gateway_secret)."
  type        = string
  sensitive   = true
}

variable "cron_secret" {
  description = "Cron-to-function shared secret (TF_VAR_cron_secret)."
  type        = string
  sensitive   = true
}

variable "attach_domains" {
  description = "Attach the custom domain after the Worker has been deployed at least once."
  type        = bool
  default     = false
}
