# Local SCI protocol build

`sci-protocol.tgz` is an npm-pack artifact built from the companion public SCI PR
branch `azaho/sci-dev:codex/build-sci-sciscape`, package version `0.1.0-alpha.1`.
Its exact byte integrity is pinned in the root package-lock.json. The tarball
contains LICENSE and NOTICE and depends only on pinned public libraries.

Source commit: `89833cb0fff4305d9fb9e13fe2f64f2d866dad85`. Build with
`npm ci --ignore-scripts && npm run build && npm pack` in its `typescript/`
directory. This is a local build dependency; no npm registry package is published.
