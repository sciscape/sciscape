# Landscape issues

Landscape (`/landscape`) is Sciscape's human-readable journal. Each issue is a signed SCI publication that carries its
own TypeScript rendering module, `files/issue.ts`. Sciscape owns the document shell, navigation, security headers,
canonical URL and asset serving, and renders the reviewed module beneath its navigation. Issues can each have their
own layout and figures; there is no shared content schema.

## The module

`files/issue.ts` exports `metadata` (title, date, description, coverage window, bundle paths of the PDF, banner and
sidebar card, and filterable sections) and `renderIssue(context)`, and optionally `markdown({ siteUrl })` for the
README and `citedPublications()` for `sci.json`. The interface is `web/src/landscape/interface.ts`.

- Imports: only types from `../../../interface.ts` (multiline imports are supported). The importer uses the pinned
  TypeScript parser in `web/node_modules`; run `cd web && npm ci` first. Runtime imports, re-exports, dynamic `import()`
  and `require` are rejected without evaluating the source. This dependency check does not replace code review.
- Everything dynamic comes from the context: `publicationId` (a bundle cannot contain its own ID), `authorName`
  (reviewed credit from the registry, never inferred from a key), `assetUrl(path)`, `issueUrl(section)`, `section`
  (`?field=`), `html` (escaping template tag: every dynamic value goes through it), `markdown`, and `figure`
  (shared bars/units/stat helper).
- Assets are bundle paths under `files/`, including subdirectories such as `files/figures/chart.svg`; Sciscape serves
  them from `/landscape/<slug>/files/`. Path components use letters, digits, `.`, `_` and `-`, and cannot be `.` or `..`.
  TypeScript source (`.ts`, `.tsx`, `.mts`, `.cts`, case-insensitive) is kept out of public assets.
- Styling: reuse the `landscape-*` classes in `web/src/client/style.css`; the page CSP forbids inline styles, so size
  figures with SVG attributes. Add any new classes in the same PR as the import.
- Coverage: each issue covers every publication admitted since the previous issue (`covers.from` = previous
  `covers.to`, exclusive; null for the first issue). Tests check the chain.

## Making an issue

1. Gather candidates admitted since the last issue:
   `node ops/landscape/candidates.mjs --since <previous covers.to> --out /tmp/landscape-candidates`.
2. Curate with agents (about three publications per busy field, plain-language headline, main result, why to read it,
   optional figure whose numbers come only from the publication's title or abstract; a few independent guest essays).
3. Write `web/src/landscape/issues/<slug>/files/issue.ts`, add a temporary registry entry, and preview with `npm run dev`.
4. Art: `python3 ops/landscape/banner.py <assets>/banner.svg` and `--portrait <assets>/card.svg`; a `cover.png` for the
   catalog preview. PDF: `python3 ops/landscape/print_pdf.py <preview>/landscape/<slug> <assets>/issue.pdf`, which
   rewrites site links to https://sciscape.io and rejects any local link.
5. Draft and publish: `npx tsx ops/landscape/draft.mts <issue.ts> <assets> <meta.json> <draft> [--supersedes <id>] [--readme <README.md>]`, then
   `sci license`, `sci check`, `sci sign --output campaign`, `sci publish campaign --to <archive>`, and
   `sci submit campaign --to https://sciscape.io --archive <archive> --account domain <domain>`.
   `markdown()` is optional: pass `--readme` when supplying the issue text yourself. An explicit README takes precedence;
   if neither is available, the tool stops before writing output. Assets are copied recursively with their directory
   structure intact; keep source files outside the assets directory so they cannot overwrite `files/issue.ts`.
6. Import the exact publication: `python3 ops/landscape/import.py <id> <slug> --archive <archive>`. It downloads and
   verifies the bundle (`sci pull`, `sci verify`), checks the module's imports without executing it, and copies the
   verified files: metadata and TypeScript source to `web/src/landscape/issues/<slug>/`, assets to `web/public/landscape/<slug>/files/`.
   Never edit the copies (Biome skips them so formatting cannot change their bytes).
7. Pin the registry entry (`slug`, `publicationId`, reviewed `authorName`, module import) in
   `web/src/landscape/registry.ts`, run `cd web && npm run check`, and open a PR. Tests re-check offline that the
   manifest digest equals the pinned ID, the signature verifies, and every imported file matches the manifest.

The Worker never fetches or executes publication code at request time; a signature establishes provenance, not
permission to run code. Corrections are new signed publications citing the original with `supersedes`; a reviewed
registry update selects the correction, and the original stays addressable.
