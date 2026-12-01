# Landscape issues

Landscape (`/landscape`) is Sciscape's human-readable journal. Each issue is a signed SCI publication carrying
its own TypeScript rendering module, `files/issue.ts`, images and PDF. Sciscape supplies the document shell,
navigation, security headers, canonical URL and rendering context. There is no separate content schema.

## Adding a published issue

1. Publish and submit the complete issue to Sciscape. Its catalog record supplies archive descriptors and publisher
   account information. The existing SCI publication format is unchanged.
2. Add one entry to `web/landscape.mjs`, newest first:

   ```js
   { slugs: ['2026-11-11', '2026-11'], publicationId: '<full 64-hex publication ID>' }
   ```

   The first slug is the canonical `YYYY-MM-DD` URL. Remaining slugs are optional aliases that redirect to it,
   preserving query parameters and browser fragments. All slugs must be unique across issues. Most new issues
   need just one slug; the first issue keeps its old monthly URL because its unchanged signed PDF links there.
3. Run `cd web && npm ci && npm run landscape:prepare`. Review the downloaded `files/issue.ts` before approving
   the registry change: a signature proves provenance, not permission to execute code. The dependency checker
   only checks imports; it is not a sandbox. Compare the generated source with the previous pin when reviewing
   a correction. Preparation prints each source file's path and signed SHA-256 for review. Record in the PR
   which publication ID's generated source was reviewed. No publication code is executed by preparation itself.
4. Preview with `npm run dev`, validate with `npm run check`, and commit only the registry entry. Do not commit
   or edit generated issue files. Deployment automatically performs the same preparation before bundling.

## Build preparation

`web/scripts/prepare-landscape.mjs` uses the repository's pinned SCI library, with no additional CLI dependency.
It reads each publication's catalog record, downloads from its archive descriptors, and verifies the complete
bundle against the pinned ID (manifest, signature, file inventory, hashes and SCI metadata). A cached ZIP is
verified again on every build. It checks `files/issue.ts` without evaluating it, then generates:

- `web/src/landscape/issues/<canonical-slug>/`: exact signed source and metadata, preserving relative type imports.
- `web/public/landscape/<canonical-slug>/files/`: exact signed assets, including nested directories.
- `web/src/landscape/generated.ts`: module imports and resolved publisher credits used by the Worker.

All three locations and `web/.cache/landscape/` are ignored by Git. Removed issues are removed from generated
output too. A download, verification or identity mismatch stops the build before replacing generated output.
A failed build leaves the running Worker in place.

Publisher names come from `publisher_names` for an associated account in Sciscape's catalog. The catalog
publication ID and public key must match the verified bundle. Names fall back to an account identifier, then
a shortened key. This is publisher credit, not proof of authorship. The name is injected as `context.authorName`
for compatibility with existing signed modules. Each normal build refreshes catalog information; a name change
appears after redeployment. There is no new database table or hand-maintained author-name field.

For development without network access, first prepare online, then use `LANDSCAPE_OFFLINE=1 npm run dev`
(or `npm run check`). `npm run landscape:prepare -- --offline` also works. Offline mode explicitly reuses the
cached catalog snapshot and re-verifies cached bundle bytes. Normal builds fail on catalog outages rather than
silently using stale identity. To recover from a corrupt cache, remove the affected ZIP in `web/.cache/landscape/`
and prepare online again.

The Worker check sets `LANDSCAPE_CI_CATALOG=1`. For a pinned ID with a public catalog fixture in
`web/tests/fixtures/landscape-catalog/`, the check reads the fixture and verifies the complete signed bundle
from the publisher archive. An ID without a fixture uses the live catalog. To add a fixture for an already
reviewed issue, run online preparation and copy its `.cache/landscape/<id>.catalog.json` to the fixture
directory as `<id>.json`. Commit the public catalog record only. The signed bundle stays in the archive.

A normal production deployment reads the live public catalog view directly from its Supabase project with
the deploy's existing anon key. This keeps publisher and visibility checks live without depending on the
running Worker. An operator can still use `LANDSCAPE_OFFLINE=1` with a prepared checkout during an outage.
That explicit mode uses the saved publisher data and verifies every bundle again.

The Worker renders the compiled module beneath the site shell and serves deployed assets. Visitors do not
fetch or execute code from the publication archive, and requests do not need a catalog lookup. The publication's
signed bytes are never rewritten, including when adding aliases or changing the site's canonical URL.

## Module contract

`files/issue.ts` exports `metadata` and `renderIssue(context)`, optionally `markdown({ siteUrl })` and
`citedPublications()` for authoring. See `web/src/landscape/interface.ts`.

- Only type-only imports from `../../../interface.ts` are allowed. The generated layout preserves this path.
  Runtime imports, re-exports, dynamic `import()` and `require` are rejected by the TypeScript AST checker.
- Context supplies the publication ID, publisher name, `assetUrl`, `issueUrl`, selected section, escaping `html`,
  Markdown renderer, and figure helper. The publication cannot contain its own ID.
- Assets use bundle paths under `files/`, including `files/figures/chart.svg`. Path components use letters, digits,
  `.`, `_` and `-`, excluding `.` and `..`. TypeScript source variants are never placed in public assets.
- Use the site's `landscape-*` styles; the CSP forbids inline styles. New shared styles need a site change.
- Coverage windows (`metadata.covers`) chain from the preceding issue; tests check this along with provenance,
  rendering, dependency policy and PDF links.

## Optional authoring tools

The scripts here help authors prepare a publication; they do not run during deployment and are not copied per
issue. Keep authoring inputs outside the generated directories, which build preparation replaces.

- `candidates.mjs --since <previous covers.to> --out <directory>` gathers catalog candidates. It also writes
  `submissions.jsonl`, the period's Landscape submissions (see `/md/LANDSCAPE.md`), and `nominated.jsonl`, the
  papers they nominate, ranked by distinct submitting accounts with each rank and reason. A submission that a later
  submission cites with `supersedes` is left out. Read the nominated papers first, then the rest of the period.
- `banner.py <output.svg>` (or `--portrait`) generates the original sunrise artwork; using it is optional.
- `print_pdf.py <preview-url> <issue.pdf>` prints an author-provided preview with public links.
- `draft.mts <issue.ts> <assets> <meta.json> <draft> [--supersedes <id>] [--readme <README.md>]` creates a draft
  from reviewed local authoring code. It executes that module. Supply `--readme` if the optional `markdown()`
  function is absent; an explicit README takes precedence. Nested assets retain their paths; keep source files
  outside the assets directory. Publish the result with the SCI CLI.

Corrections are new signed publications citing the original with `supersedes`; change the registry's pin after
review. Claire's existing issue requires no changes or republication for this workflow.
