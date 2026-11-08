terraform {
  required_version = ">= 1.13.0, < 2.0.0"
  cloud {}
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "5.28.0" }
    supabase   = { source = "supabase/supabase", version = "1.11.0" }
  }
}
provider "cloudflare" {}
provider "supabase" {}

variable "environment" {
  type = string
  validation {
    condition     = contains(["test", "production"], var.environment)
    error_message = "Use a separate test or production workspace."
  }
}
variable "supabase_organization_id" { type = string }
variable "database_password" {
  type      = string
  sensitive = true
}
variable "cloudflare_account_id" { type = string }
variable "cloudflare_zone_id" { type = string }
variable "connect_domain" {
  type    = bool
  default = false
}
variable "enable_checkpoints" {
  type    = bool
  default = false
}
locals {
  name     = var.environment == "production" ? "sciscape" : "sciscape-test"
  hostname = var.environment == "production" ? "sciscape.io" : "test.sciscape.io"
}
resource "supabase_project" "sciscape" {
  organization_id   = var.supabase_organization_id
  name              = local.name
  database_password = var.database_password
  region            = "us-east-1"
  lifecycle { prevent_destroy = true }
}
resource "supabase_settings" "sciscape" {
  project_ref = supabase_project.sciscape.id
  api = jsonencode({
    db_schema            = "sciscape_catalog_v1"
    db_extra_search_path = "public, extensions"
    max_rows             = 100
  })
}
# The Worker code and assets are released by Wrangler. Terraform owns domain attachment.
# Keep connect_domain=false until the Worker has passed its deployment smoke tests.
resource "cloudflare_workers_custom_domain" "web" {
  count      = var.connect_domain ? 1 : 0
  account_id = var.cloudflare_account_id
  zone_id    = var.cloudflare_zone_id
  hostname   = local.hostname
  service    = local.name
}
resource "cloudflare_r2_bucket" "checkpoints" {
  count      = var.enable_checkpoints ? 1 : 0
  account_id = var.cloudflare_account_id
  name       = "${local.name}-checkpoints"
  lifecycle { prevent_destroy = true }
}
resource "cloudflare_r2_managed_domain" "checkpoints" {
  count       = var.enable_checkpoints ? 1 : 0
  account_id  = var.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.checkpoints[0].name
  enabled     = false
}
output "project_ref" { value = supabase_project.sciscape.id }
output "public_origin" { value = "https://${local.hostname}" }
