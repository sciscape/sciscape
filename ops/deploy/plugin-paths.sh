#!/usr/bin/env bash
# Print the files changed since PREVIOUS_SHA that the sci plugin
# (sciscape/skills) reads from sciscape.io: the agent guides, the route that
# serves them, the researcher prompt, and the campaign page that offers the
# contribution prompt. With no usable PREVIOUS_SHA, print all of them, since
# the plugin has not been checked against this history.
# Usage: plugin-paths.sh PREVIOUS_SHA [CURRENT_SHA]
set -euo pipefail
previous="${1:-}"
current="${2:-HEAD}"
paths=(':(glob)web/content/*.md' web/src/routes/agents.ts web/src/routes/publication.ts
  web/src/html/contribution.ts)
if [[ "${previous}" =~ ^[0-9a-f]{40}$ ]] && git merge-base --is-ancestor "${previous}" "${current}" 2>/dev/null; then
  base="${previous}"
else
  base=$(git hash-object -t tree /dev/null)
fi
git diff --name-only "${base}" "${current}" -- "${paths[@]}"
