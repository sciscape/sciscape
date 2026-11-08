# Release gates

This PR implements the initial catalog, reader, verified location registration,
transactional admission, identity evidence, permanent revocation, moderation-aware
views/routes, timestamp submission/jobs, report recording, infrastructure and
backup/restore tooling. The database and browser have been exercised locally, including a fresh migration,
transactional service tests and a backup/restore drill in isolated databases.
The legacy-style catalog was checked at desktop and 390px widths.

Before live deployment and a stable protocol release:

- Provision a separate Sciscape Supabase project and protected Terraform workspace;
  configure gateway/database/provider secrets. Do not reuse legacy resources.
- Run the deployed Edge Function at the full 64 MiB baseline, including simultaneous
  requests, DNS-pinned HTTPS in the hosted Deno runtime, and deadline/lease recovery.
- Exercise real GitHub and Hugging Face publication hosting, CORS, a second archive,
  retry recovery and source failure. Local fixtures do not establish online hosting.
- Complete browser selective ZIP-range retrieval, incoming citation pagination,
  catalog preview images and reader association verification/displays.
  The current reader verifies complete ZIPs or loose bundles; reports are retained
  privately for review; mirror-failure reports schedule durable server rechecks.
  No report alone disables a mirror.
- Rehearse production backup restoration and review operational quotas, retention,
  alerts and certificate refresh. Verify required PR checks before merge.

No production resources have been created or modified, and no protocol version has
been released. All resource ownership and manual release steps are documented.

[PLAN-AUDIT.md](PLAN-AUDIT.md) maps the plan to implementation evidence and lists
remaining design requirements. The draft label does not waive those requirements.

GitHub currently rejects branch protection for this private repository (HTTP 403,
account upgrade required). Passing CI must be checked manually before merge until
required-check enforcement becomes available; repository visibility is unchanged.
