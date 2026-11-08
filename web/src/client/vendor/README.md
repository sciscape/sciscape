# Vendored browser libraries

Copied byte-for-byte from the npm tarballs below (only the trailing
`//# sourceMappingURL=` comment was removed). The reader bundles them with
esbuild; nothing is loaded from a CDN.

| Library | Version | npm tarball | Tarball integrity | File |
| --- | --- | --- | --- | --- |
| markdown-it | 15.0.3 | https://registry.npmjs.org/markdown-it/-/markdown-it-15.0.3.tgz | `sha512-+Az7Ojz3iRGu8KYMvJ6xVhvrxP3eE+vEtJX75Ow88XBpcQNV/0lGX5ZynIIBftREo4DC2jsveAMDaeltmm8QvQ==` | `dist/browser/markdown-it.esm.min.mjs` → `markdown-it-15.0.3.mjs` |
| DOMPurify | 3.4.17 | https://registry.npmjs.org/dompurify/-/dompurify-3.4.17.tgz | `sha512-B/pSlYVHQ58kqISD/yDjuJ1yfzI34m1gF4lAod2bwSRhiN4K5Cl3H8Af7hqB2PmTL911tdEudnnXn5FnhRoz0w==` | `dist/purify.es.mjs` → `dompurify-3.4.17.mjs` |

Licenses: `markdown-it.LICENSE` (MIT), `dompurify.LICENSE` (Apache-2.0) and
`dompurify.LICENSE-MPL` (MPL-2.0; DOMPurify is dual-licensed). `npm run build`
copies them to `public/assets/licenses/`.

The `.d.mts` files are minimal hand-written declarations for the APIs used.

To update: replace the files and versions here, update the imports in
`../render.ts`, and run `npm run check` (the sanitization tests in
`tests/client/render.test.ts` must pass). Do not replace the sanitizer with a
custom parser.
