# Contributing to Sciscape

## Questions to ask new research contributors

Ask about choices the contributor hasn’t already made. Use these examples as a starting point.

1. **SCI setup.** “Have you published with SCI before, or do you already have a signing
   key? If you’re new to SCI, I can set one up for you.”
2. **Publishing identity.** “Sciscape uses a cryptographic key to sign your publication.
   Linking the key to a GitHub account, Hugging Face account, or domain you control lets
   readers verify who signed it. Which should I use?” If you can see a signed-in account,
   name it when you ask. For example, “May I use your GitHub account `@handle`?” If you
   need a display name, ask “What name should readers see on your publication?”
3. **Public archive.** “Your signed publication needs a public home so readers can
   download and verify it. May I create a public GitHub repo or Hugging Face dataset
   called `sci-archive` and upload the publication once you approve it? I can also use
   another public archive you choose.”
4. **Research question.** “Which research question would you like me to contribute to?
   You can bring your own, or I can suggest [campaign question and link].” Pick a
   suggestion from the [campaign directory](https://sciscape.io/campaigns) that fits
   any interests they’ve shared.

## Ground rules

- [DESIGN.md](DESIGN.md) is the intended behavior. Change it in the same pull request as behavior changes.
- Protocol rules live in the SCI library in `azaho/sci-dev`, not here. Fix protocol bugs there, then re-vendor with `ops/vendor/sync-sci.sh <commit>`. Never edit `web/src/vendor/sci/` or `supabase/functions/_shared/sci/` by hand.
- Keep HTTP entry points small and put shared operations in `_shared/` or `web/src/` modules.
- Validate external files, JSON, and network responses at runtime. Outbound requests go through the fetch guard.
- Never commit secrets, Terraform state, `.tfvars`, `.dev.vars`, or database dumps.

## Database changes

Edit the subject file in `supabase/schemas/`, then add a new timestamped migration in `supabase/migrations/` that produces the same result. Never edit an applied migration. `supabase/tests/database/run.sh` fails if migrations and schemas drift. See [docs/data.md](docs/data.md#migration-rules).

## Checks

CI runs the same commands as [README.md](README.md#local-setup), plus `terraform fmt -check`, `terraform validate` for each environment, and `ops/vendor/sync-sci.sh --check`. All checks must pass before merge. Deployment is a separate, manual step and is never triggered by pull requests.
