#!/usr/bin/env bash
# Release Sciscape code and database changes to one environment.
#
#   ops/deploy/deploy.sh ENV TARGET... [--env-file FILE] [--dry-run] [--yes]
#
#   ENV      production | test
#   TARGET   check | migrations | functions | worker | cron | all
#            (all = check migrations functions worker cron)
#
# Secrets come from an environment file outside the repository (default
# ~/.config/sciscape/ENV.env); see ops/README.md for its keys. The script
# refuses a dirty working tree, and production requires --yes.
set -euo pipefail
# shellcheck source=SCRIPTDIR/../lib/common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/common.sh"

usage() { sed -n '2,13p' "$0"; exit 2; }

env_name=""
targets=()
env_file=""
dry_run=0
assume_yes=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    production|test) [[ -z "${env_name}" ]] || usage; env_name="$1"; shift ;;
    check|migrations|functions|worker|cron) targets+=("$1"); shift ;;
    all) targets+=(check migrations functions worker cron); shift ;;
    --env-file) env_file="$2"; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    --yes) assume_yes=1; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[[ -n "${env_name}" && ${#targets[@]} -gt 0 ]] || usage

root="$(git -C "${OPS_DIR}" rev-parse --show-toplevel 2>/dev/null)" || die "not inside a git repository"
require_clean_tree "${root}"
commit="$(git -C "${root}" rev-parse HEAD)"

if [[ "${env_name}" == "production" && "${assume_yes}" -ne 1 && "${dry_run}" -ne 1 ]]; then
  die "production deploy requires --yes"
fi

env_file="${env_file:-${HOME}/.config/sciscape/${env_name}.env}"
require_outside_repo "${env_file}" "${root}"
set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

require_var() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "${name} is not set in ${env_file}"
  done
}
require_var SUPABASE_PROJECT_REF
[[ "${SCISCAPE_ENVIRONMENT:-}" == "${env_name}" ]] || die "SCISCAPE_ENVIRONMENT in ${env_file} must be ${env_name}"

# Dry-run prints commands with secret values replaced by ***.
run() {
  if [[ "${dry_run}" -eq 1 ]]; then
    local arg out=()
    for arg in "$@"; do
      case "${arg}" in
        "${SUPABASE_DB_PASSWORD:-\$unset}"|"${SCISCAPE_GATEWAY_SECRET:-\$unset}"|"${SUPABASE_ANON_KEY:-\$unset}"|"${SCISCAPE_CRON_SECRET:-\$unset}") out+=("***") ;;
        *) out+=("${arg}") ;;
      esac
    done
    printf '+ %s\n' "${out[*]}"
  else
    "$@"
  fi
}

worker_env() { [[ "${env_name}" == "production" ]] && echo "production" || echo "test"; }

deploy_check() {
  log "check: migrations match schemas"
  run "${root}/supabase/tests/database/check_schema_drift.sh"
}

deploy_migrations() {
  require_var SUPABASE_DB_PASSWORD SUPABASE_ACCESS_TOKEN
  [[ "${dry_run}" -eq 1 ]] || require_cmd supabase
  log "migrations -> ${SUPABASE_PROJECT_REF}"
  run supabase --workdir "${root}" link --project-ref "${SUPABASE_PROJECT_REF}" --password "${SUPABASE_DB_PASSWORD}"
  run supabase --workdir "${root}" db push --linked --password "${SUPABASE_DB_PASSWORD}"
}

deploy_functions() {
  require_var SUPABASE_ACCESS_TOKEN
  [[ "${dry_run}" -eq 1 ]] || require_cmd supabase
  local dir name found=0
  for dir in "${root}"/supabase/functions/*/; do
    [[ -d "${dir}" ]] || continue
    name="$(basename "${dir}")"
    [[ "${name}" == _* ]] && continue
    found=1
    log "function ${name} -> ${SUPABASE_PROJECT_REF}"
    # verify_jwt and other settings come from supabase/config.toml.
    run supabase --workdir "${root}" functions deploy "${name}" --project-ref "${SUPABASE_PROJECT_REF}"
  done
  [[ "${found}" -eq 1 ]] || log "no functions under supabase/functions; skipped"
}

deploy_worker() {
  require_var CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID SCISCAPE_GATEWAY_SECRET SUPABASE_ANON_KEY
  [[ -f "${root}/web/wrangler.jsonc" ]] || { log "web/wrangler.jsonc not found; worker skipped"; return 0; }
  [[ "${dry_run}" -eq 1 ]] || require_cmd npx
  log "worker -> $(worker_env)"
  if [[ "${dry_run}" -eq 1 ]]; then
    printf '+ (cd web && npx wrangler deploy --env %s --var SCISCAPE_COMMIT:%s)\n' "$(worker_env)" "${commit}"
    printf '+ npx wrangler secret put SCISCAPE_GATEWAY_SECRET --env %s <<< ***\n' "$(worker_env)"
    printf '+ npx wrangler secret put SUPABASE_ANON_KEY --env %s <<< ***\n' "$(worker_env)"
  else
    (cd "${root}/web" && npx wrangler deploy --env "$(worker_env)" --var "SCISCAPE_COMMIT:${commit}")
    printf '%s' "${SCISCAPE_GATEWAY_SECRET}" | (cd "${root}/web" && npx wrangler secret put SCISCAPE_GATEWAY_SECRET --env "$(worker_env)")
    printf '%s' "${SUPABASE_ANON_KEY}" | (cd "${root}/web" && npx wrangler secret put SUPABASE_ANON_KEY --env "$(worker_env)")
  fi
}

deploy_cron() {
  require_var DATABASE_URL SCISCAPE_CRON_SECRET
  log "cron schedules -> ${SUPABASE_PROJECT_REF}"
  local url="https://${SUPABASE_PROJECT_REF}.supabase.co/functions/v1"
  if [[ "${dry_run}" -eq 1 ]]; then
    printf '+ psql DATABASE_URL -v functions_url=%s -v cron_secret=*** -f %s\n' "${url}" "${OPS_DIR}/deploy/cron.sql"
  else
    psql_url "${DATABASE_URL}" -v functions_url="${url}" -v cron_secret="${SCISCAPE_CRON_SECRET}" -f "${OPS_DIR}/deploy/cron.sql"
  fi
}

log "deploying ${commit} to ${env_name}: ${targets[*]}"
for target in "${targets[@]}"; do
  "deploy_${target}"
done
log "done"
