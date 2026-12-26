#!/usr/bin/env bash
# Shared helpers for ops scripts. Source this file.
# shellcheck disable=SC2034  # variables are used by sourcing scripts

set -euo pipefail

OPS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Tables in sciscape_private that hold records, in foreign-key order.
# verification_locks and rate_limits are transient, and catalog_totals_cache and
# citation_edges are derived; none of them is exported.
RECORD_TABLES=(
  settings
  signing_keys
  publications
  locations
  citations
  revocations
  account_claims
  vote_events vote_claims current_votes
  rating_grants rating_events rating_details
  admission_claims
  timestamp_proofs
  block_events
  reports
  jobs
  campaign_fields
  campaign_field_subjects
  campaign_editorial_events
)
TRANSIENT_TABLES=(verification_locks rate_limits catalog_totals_cache catalog_contributors_cache citation_edges citation_counts_cache active_blocks_cache discovery_order vote_counts_cache effective_campaign_parents_cache effective_campaign_fields_cache campaign_field_totals_cache campaign_field_activity_cache homepage_feed_cache homepage_byline_dirty catalog_snapshot_dirty catalog_search_vectors search_index_pending)

log() { printf '[%s] %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

require_cmd() {
  local cmd
  for cmd in "$@"; do
    command -v "${cmd}" >/dev/null 2>&1 || die "required command not found: ${cmd}"
  done
}

# Locate a PostgreSQL client binary, preferring PG_BIN_DIR.
pg_tool() {
  local name="$1"
  if [[ -n "${PG_BIN_DIR:-}" && -x "${PG_BIN_DIR}/${name}" ]]; then
    printf '%s\n' "${PG_BIN_DIR}/${name}"
  elif command -v "${name}" >/dev/null 2>&1; then
    command -v "${name}"
  else
    die "PostgreSQL client not found: ${name} (set PG_BIN_DIR)"
  fi
}

# psql_url URL [args...]: psql with strict error handling.
psql_url() {
  local url="$1"
  shift
  "$(pg_tool psql)" -X -q -v ON_ERROR_STOP=1 -d "${url}" "$@"
}

# CI uses Supabase's IPv4 session pooler with TLS for database jobs.
supabase_pooler_url() {
  python3 - <<'PYURL'
import os
import re
from urllib.parse import quote

host = os.environ.get('SUPABASE_DB_HOST', '')
project = os.environ.get('SUPABASE_PROJECT_REF', '')
password = os.environ.get('SUPABASE_DB_PASSWORD', '')
if not re.fullmatch(r'[a-z0-9.-]+', host):
    raise SystemExit('SUPABASE_DB_HOST must be a hostname')
if not re.fullmatch(r'[a-z]{20}', project):
    raise SystemExit('SUPABASE_PROJECT_REF must be a 20-letter project reference')
if not password:
    raise SystemExit('SUPABASE_DB_PASSWORD is not set')
print(f'postgresql://postgres.{project}:{quote(password, safe="")}@{host}:5432/postgres?sslmode=require')
PYURL
}

# Latest applied migration version in the target database.
migration_version() {
  psql_url "$1" -At -c "select coalesce(max(version), '') from supabase_migrations.schema_migrations"
}

# Refuse to continue when the working tree has uncommitted or untracked files.
require_clean_tree() {
  local root="$1"
  git -C "${root}" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "${root} is not a git work tree"
  if [[ -n "$(git -C "${root}" status --porcelain --untracked-files=normal)" ]]; then
    git -C "${root}" status --short >&2
    die "working tree is dirty; commit or stash before deploying"
  fi
}

# Path must exist and lie outside the repository (secrets never in Git).
require_outside_repo() {
  local path="$1" root="$2" abs
  [[ -f "${path}" ]] || die "file not found: ${path}"
  # Resolve symlinks on both sides (e.g. macOS /tmp -> /private/tmp).
  abs="$(cd "$(dirname "${path}")" && pwd -P)/$(basename "${path}")"
  case "${abs}/" in
    "$(cd "${root}" && pwd -P)"/*) die "refusing to read secrets from inside the repository: ${abs}" ;;
  esac
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}
