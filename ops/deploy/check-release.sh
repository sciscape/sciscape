#!/usr/bin/env bash
# Deployment eligibility for the events allowed by deploy.yml.
set -euo pipefail

main_sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
if [[ "$main_sha" != "$RELEASE_SHA" ]]; then
  echo "::error::Release commit $RELEASE_SHA has been superseded. Current main is $main_sha."
  exit 1
fi

# The release job's condition already verified the triggering Checks run.
if [[ "$GITHUB_EVENT_NAME" == workflow_run ]]; then
  exit 0
fi

# For manual releases, ask for runs by SHA. GitHub's status filter can omit
# completed runs, so verify the actual conclusion from each returned run.
runs=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/workflows/checks.yml/runs?head_sha=$RELEASE_SHA&per_page=100")
if ! jq -es --arg sha "$RELEASE_SHA" --arg repo "$GITHUB_REPOSITORY" '
  any(.[].workflow_runs[];
    .head_sha == $sha and .head_branch == "main" and .head_repository.full_name == $repo
    and .status == "completed" and .conclusion == "success"
    and (.event == "push" or .event == "workflow_dispatch"))
' <<< "$runs" >/dev/null; then
  echo "::error::No completed, successful Checks run found for main commit $RELEASE_SHA. Run Checks on main before retrying Deploy."
  exit 1
fi
