terraform {
  required_version = ">= 1.9.0"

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
}
