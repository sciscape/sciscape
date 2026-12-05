#!/usr/bin/env bash
# Compare against the last successful Deploy workflow, including missed releases.
# Usage: select-target.sh PREVIOUS_SHA [CURRENT_SHA]; prints all, worker, or none.
set -euo pipefail
previous="${1:-}"
current="${2:-HEAD}"
if [[ ! "${previous}" =~ ^[0-9a-f]{40}$ ]] || ! git merge-base --is-ancestor "${previous}" "${current}" 2>/dev/null; then
  echo all
  exit 0
fi
# Unknown application/configuration changes get the conservative full release.
# Documentation and infrastructure have their own lifecycle.
target=none
while IFS= read -r path; do
  case "${path}" in
    web/*|paper/*) [[ "${target}" == all ]] || target=worker ;;
    docs/*|infra/*|ops/search-seed/*|ops/deploy/select-target.sh|*.md|LICENSE|.gitignore|\
    .github/workflows/checks.yml|.github/workflows/infrastructure.yml|.github/workflows/stage-search.yml) ;;
    *) target=all ;;
  esac
done < <(git diff --name-only "${previous}" "${current}")
echo "${target}"
