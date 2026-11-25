variable "contact_inboxes" {
  description = "Team inboxes keyed by teammate name. Cloudflare emails each new owner a verification link."
  type        = map(string)
  sensitive   = true
  nullable    = false

  validation {
    condition     = length(var.contact_inboxes) > 0 && alltrue([for email in values(var.contact_inboxes) : can(regex("^[^@,[:space:]]+@[^@,[:space:]]+$", email))])
    error_message = "Provide at least one teammate with a valid email address."
  }
}

resource "cloudflare_email_routing_address" "team" {
  for_each   = toset(nonsensitive(keys(var.contact_inboxes)))
  account_id = var.cloudflare_account_id
  email      = var.contact_inboxes[each.key]
}

resource "cloudflare_workers_script" "contact" {
  account_id         = var.cloudflare_account_id
  script_name        = "sciscape-contact"
  main_module        = "worker.mjs"
  content            = file("${path.module}/../../../email/worker.mjs")
  compatibility_date = "2026-10-01"
  observability      = { enabled = true }
  bindings = [{
    name = "CONTACT_RECIPIENTS"
    type = "secret_text"
    text = join(",", [for inbox in cloudflare_email_routing_address.team : inbox.email])
  }]
}

resource "cloudflare_email_routing_settings" "contact" {
  zone_id = var.cloudflare_zone_id
}

resource "cloudflare_email_routing_rule" "contact" {
  zone_id  = cloudflare_email_routing_settings.contact.zone_id
  name     = "Team contact"
  enabled  = true
  matchers = [{ type = "literal", field = "to", value = "hi@sciscape.io" }]
  actions  = [{ type = "worker", value = [cloudflare_workers_script.contact.script_name] }]
}
