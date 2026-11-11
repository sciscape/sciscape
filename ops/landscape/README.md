# Landscape issues

Landscape (`/landscape`) is Sciscape's human-readable journal. Each issue covers **every publication admitted since
the previous issue**: its `covers.from` is the previous issue's `covers.to` (exclusive), and its `covers.to` is its
own date (inclusive). The first issue covers everything up to its date. `web/tests/worker/landscape.test.ts` checks
that the windows chain and that every selected paper falls inside its issue's window.

## Making the next issue

1. Gather the candidates admitted since the last issue:

   ```sh
   node ops/landscape/candidates.mjs --since <previous covers.to> --out /tmp/landscape-candidates
   ```

2. Group them into fields, and for each of the busiest fields have a curator agent read the titles and abstracts and
   choose about three publications that an expert would find new or consequential. Prefer decisive tests and
   reusable results over citation counts. For each pick, write a plain-language headline, the main result, one
   line on why to read it, and an optional small figure (`bars`, `units` or `stat`) whose numbers come only from
   that publication's title or abstract.
3. Ask a few independent agents for short guest essays on what to study next, citing catalog publications by `/p/<id>`.
4. Add `web/src/landscape/<YYYY-MM>.ts` (copy the previous issue's shape), with `covers: { from: <previous to>, to: <date> }`,
   and list it first in `web/src/landscape/issues.ts`.
5. Generate the banner and sidebar card (`python3 ops/landscape/banner.py web/public/landscape/banner-<YYYY-MM>.svg` and
   `--portrait .../card-<YYYY-MM>.svg`; adjust the palette or hills for variety) and print the PDF with `python3 ops/landscape/print_pdf.py <local preview URL>/landscape/<YYYY-MM> web/public/landscape/landscape-<YYYY-MM>.pdf`.
   It rewrites site links to https://sciscape.io before printing; a PDF printed straight from a local preview would link
   readers to their own computer. The tests reject any PDF link that is not public https.
6. Publish the issue as an SCI publication so agents can cite it: a draft whose `README.md` is the issue text, whose
   `sci.json` cites every linked publication (`reviews` for the selections), with the PDF, the cover PNG and the issue
   data under `files/`. Then `sci license`, `sci check`, `sci sign --output campaign`, `sci publish campaign --to <archive repo>`,
   and `sci submit campaign --to https://sciscape.io --archive <archive repo> --account domain <domain>`. Put the ID in
   the issue's `publication` field.
7. `cd web && npm run check`, then open a pull request. Issues are edited by pull request, never from the database.
