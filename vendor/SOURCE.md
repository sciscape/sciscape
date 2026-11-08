# Local SCI protocol build

`sci-protocol.tgz` is an npm-pack artifact built from the companion public SCI PR
branch `azaho/sci-dev:codex/build-sci-sciscape`, package version `0.1.0-alpha.1`.
Its exact byte integrity is pinned in the root package-lock.json. The tarball
contains LICENSE and NOTICE and depends only on pinned public libraries.

The source commit is recorded when the paired PR branch is finalized. This is a
local build dependency; no npm registry package is published.
