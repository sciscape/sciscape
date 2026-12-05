#!/usr/bin/env bash
# Release Sciscape code and database changes to one environment.
#
#   ops/deploy/deploy.sh ENV TARGET... [--env-file FILE | --from-env] [--dry-run] [--yes]
#
#   ENV      production | test
#   TARGET   check | migrations | functions | worker | cron | all
#            (all = check migrations functions cron worker)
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
from_env=0
dry_run=0
assume_yes=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    production|test) [[ -z "${env_name}" ]] || usage; env_name="$1"; shift ;;
    check|migrations|functions|worker|cron) targets+=("$1"); shift ;;
    all) targets+=(check migrations functions cron worker); shift ;;
    --env-file) env_file="$2"; shift 2 ;;
    --from-env) from_env=1; shift ;;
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

if [[ "${from_env}" -eq 1 ]]; then
  [[ -z "${env_file}" ]] || die "choose --from-env or --env-file, not both"
else
  env_file="${env_file:-${HOME}/.config/sciscape/${env_name}.env}"
  require_outside_repo "${env_file}" "${root}"
  set -a
  # shellcheck disable=SC1090
  source "${env_file}"
  set +a
fi

require_var() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "${name} is not set"
  done
}
require_var SUPABASE_PROJECT_REF
[[ "${SUPABASE_PROJECT_REF}" =~ ^[a-z]{20}$ ]] || die "SUPABASE_PROJECT_REF must be a 20-letter project reference"
export SUPABASE_DB_PASSWORD="${SUPABASE_DB_PASSWORD:-}"
export SUPABASE_ACCESS_TOKEN="${SUPABASE_ACCESS_TOKEN:-}"
export CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:-}"
export CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-}"
export SCISCAPE_GATEWAY_SECRET="${SCISCAPE_GATEWAY_SECRET:-}"
export SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-}"

# CI can keep the password in one secret and the pooler host in a public variable.
# Construct the URL only in memory; local operators can still supply DATABASE_URL.
export SUPABASE_PROJECT_REF
needs_database=0
for target in "${targets[@]}"; do
  case "${target}" in migrations|cron) needs_database=1 ;; esac
done
if [[ "${needs_database}" -eq 1 && -z "${DATABASE_URL:-}" && -n "${SUPABASE_DB_HOST:-}" ]]; then
  export SUPABASE_DB_HOST
  DATABASE_URL="$(supabase_pooler_url)"
fi

# Validate every target before making any remote change.
for target in "${targets[@]}"; do
  case "${target}" in
    migrations) require_var DATABASE_URL ;;
    functions) require_var SUPABASE_ACCESS_TOKEN ;;
    worker) require_var CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID SCISCAPE_GATEWAY_SECRET SUPABASE_ANON_KEY ;;
    cron) require_var DATABASE_URL SCISCAPE_CRON_SECRET ;;
  esac
done
release_tmp=""
worker_config=""
cleanup() {
  [[ -z "${release_tmp}" ]] || rm -rf "${release_tmp}"
  [[ -z "${worker_config}" ]] || rm -f "${worker_config}"
}
trap cleanup EXIT
[[ "${SCISCAPE_ENVIRONMENT:-}" == "${env_name}" ]] || die "SCISCAPE_ENVIRONMENT must be ${env_name}"

# Dry-run prints commands with secret values replaced by ***.
run() {
  if [[ "${dry_run}" -eq 1 ]]; then
    local arg out=()
    for arg in "$@"; do
      case "${arg}" in
        "--remote=${DATABASE_URL:-\$unset}") out+=("--remote=***") ;;
        "${SUPABASE_DB_PASSWORD:-\$unset}"|"${SCISCAPE_GATEWAY_SECRET:-\$unset}"|"${SUPABASE_ANON_KEY:-\$unset}"|"${SCISCAPE_CRON_SECRET:-\$unset}"|"${DATABASE_URL:-\$unset}") out+=("***") ;;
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
  require_var DATABASE_URL
  [[ "${dry_run}" -eq 1 ]] || require_cmd supabase
  if [[ "${env_name}" == production && "${SCISCAPE_BACKUPS_ENABLED:-}" == true ]]; then
    log "verifying a production backup before migrations"
    SCISCAPE_BACKUP_DATABASE_URL="${DATABASE_URL}" run python3 "${root}/ops/backup/publish.py" pre-migration
  fi
  log "migrations -> ${SUPABASE_PROJECT_REF}"
  # An explicit session-pooler URL avoids CLI discovery permissions and IPv6-only hosts.
  run supabase --workdir "${root}" db push --remote="${DATABASE_URL}" --yes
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
    run supabase --workdir "${root}" functions deploy "${name}" --remote="${SUPABASE_PROJECT_REF}" --use-api --yes
  done
  [[ "${found}" -eq 1 ]] || log "no functions under supabase/functions; skipped"
}

deploy_worker() {
  require_var CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID SCISCAPE_GATEWAY_SECRET SUPABASE_ANON_KEY
  [[ -f "${root}/web/wrangler.jsonc" ]] || { log "web/wrangler.jsonc not found; worker skipped"; return 0; }
  [[ "${dry_run}" -eq 1 ]] || require_cmd npx
  log "worker -> $(worker_env)"
  local supabase_url="https://${SUPABASE_PROJECT_REF}.supabase.co"
  if [[ "${dry_run}" -eq 1 ]]; then
    printf '+ (cd web && npx wrangler d1 list --json; apply D1 migrations when configured)\n'
    printf '+ (cd web && npx wrangler deploy --env %s --var SCISCAPE_COMMIT:%s --var SUPABASE_URL:%s --secrets-file PRIVATE_FILE)\n' "$(worker_env)" "${commit}" "${supabase_url}"
  else
    release_tmp="$(mktemp -d)"
    chmod 700 "${release_tmp}"
    (umask 077; python3 - "${release_tmp}/worker-secrets.json" <<'PYSECRETS'
import json, os, sys
with open(sys.argv[1], "w") as out:
    json.dump({name: os.environ[name] for name in ["SCISCAPE_GATEWAY_SECRET", "SUPABASE_ANON_KEY"]}, out)
PYSECRETS
    )
    worker_config="${root}/web/.wrangler-search.$$.json"
    (
      cd "${root}/web"
      if [[ "${env_name}" == production ]]; then
        export LANDSCAPE_CATALOG_PROJECT_REF="${SUPABASE_PROJECT_REF}"
      fi
      local config_file=wrangler.jsonc database_id="${SCISCAPE_D1_SEARCH_ID:-}" database_name database_info
      if [[ -z "${database_id}" ]]; then
        database_name="sciscape-search"
        [[ "${env_name}" == production ]] || database_name="sciscape-test-search"
        if database_info="$(npx --no-install wrangler d1 list --json 2>"${release_tmp}/d1-discovery.log")"; then
          database_id="$(python3 -c 'import json, sys; print(next((d["uuid"] for d in json.load(sys.stdin) if d["name"] == sys.argv[1]), ""))' "${database_name}" <<<"${database_info}")"
          [[ -n "${database_id}" ]] || log "D1 search database ${database_name} has not been provisioned"
        else
          log "D1 search database not found or not readable with the Cloudflare deployment token"
        fi
      fi
      if [[ -n "${database_id}" ]]; then
        node scripts/search-config.mjs wrangler.jsonc "${worker_config}" "$(worker_env)" "${database_id}"
        config_file="${worker_config}"
        npx --no-install wrangler d1 migrations apply SEARCH_INDEX --remote --env "$(worker_env)" --config "${config_file}"
      fi
      npx --no-install wrangler deploy --env "$(worker_env)" --config "${config_file}" \
        --var "SCISCAPE_COMMIT:${commit}" --var "SUPABASE_URL:${supabase_url}" \
        --secrets-file "${release_tmp}/worker-secrets.json"
    )
    rm -rf "${release_tmp}"
    release_tmp=""
  fi
}

deploy_cron() {
  require_var DATABASE_URL SCISCAPE_CRON_SECRET
  log "cron schedules -> ${SUPABASE_PROJECT_REF}"
  local url="https://${SUPABASE_PROJECT_REF}.supabase.co/functions/v1"
  if [[ "${dry_run}" -eq 1 ]]; then
    printf '+ psql DATABASE_URL -v functions_url=%s -v cron_secret=*** -f %s\n' "${url}" "${OPS_DIR}/deploy/cron.sql"
    printf '+ psql DATABASE_URL -f %s\n' "${OPS_DIR}/deploy/homepage-feed-warm.sql"
  else
    psql_url "${DATABASE_URL}" -v functions_url="${url}" -v cron_secret="${SCISCAPE_CRON_SECRET}" -f "${OPS_DIR}/deploy/cron.sql"
    psql_url "${DATABASE_URL}" -f "${OPS_DIR}/deploy/homepage-feed-warm.sql"
  fi
}

log "deploying ${commit} to ${env_name}: ${targets[*]}"
for target in "${targets[@]}"; do
  "deploy_${target}"
done
log "done"
