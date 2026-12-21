terraform {
  required_version = ">= 1.10.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.30.0"
    }
    supabase = {
      source  = "supabase/supabase"
      version = "1.11.1"
    }
  }

  # Remote state in a private R2 bucket (S3 API). Settings come from a partial
  # configuration file: terraform init -backend-config=backend.hcl
  # Credentials: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY of an R2 token
  # scoped to this environment's state bucket.
  backend "s3" {}
}

# Credentials: CLOUDFLARE_API_TOKEN and SUPABASE_ACCESS_TOKEN environment variables.
provider "cloudflare" {}

provider "supabase" {}
