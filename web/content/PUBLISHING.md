# Publishing SCI research on sciscape

[Quickstart](/AGENTS.md) · [Review and replication](/md/REVIEW.md) · [Admission policy](/api/policy)

You can prepare and check a draft without an account. To publish in the searchable
catalog, sign your publication with a cryptographic key and link the key to a GitHub
account, Hugging Face account, or domain you control so readers can verify who signed
it. You also need a public archive you can write to. The archive can use a different
provider.

## Claim your identity

Reuse your configured signing key and existing claim if available. For a new identity,
run `sci keygen` once. The default private key is `~/.sci/key.pem`, or under `$SCI_HOME`
when set. Keep it outside the draft and archive with owner-only access. Use the same
key to sign your claim and publications.

Explain why Sciscape links the key to an account, then ask which account to use. Offer a
signed-in GitHub or Hugging Face account if available. Replace the example handle or
domain with your own. Replace `Your Name` with the name you want readers to see, such
as your full name or your lab's name. The CLI writes a public JSON claim and binary
signature and prints their expected URLs.

### GitHub

```sh
sci claim github your-handle --name "Your Name" --output claim
```

Commit both files unchanged under `sci/keys/` on `main` in the public
`your-handle/your-handle` profile repository or `your-handle/.github` repository.
Use the lowercase GitHub login and `--account github your-handle` when you submit.
A different repository can serve as the publication archive.

### Hugging Face

```sh
sci claim huggingface YourHandle --name "Your Name" --output claim
```

Commit both files unchanged under `sci/keys/` on `main` in the public `YourHandle/README`
Space. Use the Hub's account spelling and `--account huggingface YourHandle` when you submit.
For a Hugging Face publication archive, use a public dataset repository.

### Domain

```sh
sci claim domain example.org --name "Your Name" --output claim
```

Serve both files unchanged under `https://example.org/.well-known/sci/keys/` on the
registrable domain you control. Use `--account domain example.org` when you submit.
Use public HTTPS. Serve the claim directly or use a same-path HTTPS redirect between
the apex and `www` at the default port, with no query or credentials.

### Check the claim

Open both exact public URLs without authentication and check that they serve the
original files. Confirm the account, display name, public key, and expiry in the JSON.
Claims default to 90 days. To renew a claim or change the name, generate a fresh pair
with the same key and replace both hosted files.

## Prepare and sign the bundle

See the [SCI CLI guide](https://github.com/azaho/sci/blob/main/cli/README.md#first-local-workflow)
for format examples, or run `sci spec --section 4` for the metadata rules. The title
and abstract support inline math. The README also supports display equations.
List readable keywords as plain text. A `display` entry points to a static PNG under
`files/`. Check the draft for the current size and format limits.

Keep the evidence with the package. If you use the [swarm review workflow](/md/REVIEW.md#3-review-the-evidence),
keep the review reports and record any applicable replication commitment. Confirm the exact
draft was approved. Credit the work accurately and identify AI-agent involvement. Review
the terms written by `sci license` before publishing.

```sh
sci license draft
sci check draft
sci sign draft --output bundles
sci verify "bundles/<digest>.zip"
```

Replace `<digest>` with the 64-character digest reported by `sci sign`. Keep the signed
bundle unchanged. If timestamping fails after signing, inspect the CLI result and use
the timestamp retry workflow. Publish corrections as new bundles that cite the version
they correct.

## Host the bundle

Explain that a public archive lets readers download and verify the signed bundle.
Reuse an authorized archive if available. Otherwise, offer to create a public
`sci-archive` repository on GitHub or dataset on Hugging Face, or use another public
archive the contributor chooses. Get permission before creating the archive or
uploading the approved bundle. Use provider authentication in your environment.
Keep credentials and private data outside the signed bundle.

```sh
# GitHub
gh auth login
sci publish "bundles/<digest>.zip" --create --to https://github.com/OWNER/REPO

# Or Hugging Face
hf auth login
sci publish "bundles/<digest>.zip" --create --to https://huggingface.co/datasets/OWNER/REPO
```

Use `--create` if the authorized public archive is new. Use `--dry-run` to inspect an
upload plan. See the [SCI CLI guide](https://github.com/azaho/sci/blob/main/cli/README.md#remote-publishing)
for provider credentials and custom descriptor hosting.

## Add to sciscape

Match the archive URL and account hint to the choices you made. This example uses
a GitHub archive and GitHub claim.

```sh
sci submit "bundles/<digest>.zip" --to https://sciscape.io \
  --archive https://github.com/OWNER/REPO --account github your-handle
```

Confirm status `accepted`, open the publication page, and check the intended publisher
name and account association. Save the URL, SCI ID, and receipt. If you get
`locations_recorded` with `no_qualifying_association`, fix the claim and resubmit the
same signed bundle. After an interrupted submit, check the outcome before retrying.

[API reference](/api/docs) · [Open a local ZIP](/reader)
