#!/usr/bin/env bash
# Logical backup of sciscape_private (schema + data, transient tables' data
# excluded) in pg_dump custom format, plus a metadata file.
#
#   ops/backup/backup.sh --out-dir DIR [--db-url URL]
# If no URL is given, use the SCISCAPE_BACKUP_DATABASE_URL environment variable.
#
# Output: DIR/sciscape-<UTC timestamp>.dump and .json (migration version,
# per-table row counts read from the dump itself, SHA-256).
# Keep backups out of Git; store them encrypted in protected storage.
set -euo pipefail
umask 077
# shellcheck source=SCRIPTDIR/../lib/common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/common.sh"

db_url="${SCISCAPE_BACKUP_DATABASE_URL:-}"
out_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --db-url) db_url="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "${db_url}" && -n "${out_dir}" ]] || die "provide --out-dir and a database URL"
mkdir -p "${out_dir}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
dump="${out_dir}/sciscape-${stamp}.dump"
meta="${out_dir}/sciscape-${stamp}.json"
database_info() {
  psql_url "${db_url}" -At -c "
    select json_build_object(
      'database', current_database(),
      'server_version', current_setting('server_version'),
      'migration_version', coalesce(max(version), ''),
      'applied_migrations', coalesce(json_agg(version order by version), '[]'::json))
    from supabase_migrations.schema_migrations"
}
log "reading database migration history"
info="$(database_info)"
version="$(python3 -I -c 'import json,sys; print(json.loads(sys.argv[1])["migration_version"])' "${info}")"
[[ -n "${version}" ]] || die "target has no recorded migrations"

exclude=()
for table in "${TRANSIENT_TABLES[@]}"; do
  exclude+=("--exclude-table-data=sciscape_private.${table}")
done

log "dumping sciscape_private (migration ${version})"
dump_tool="$(pg_tool pg_dump)"
"${dump_tool}" --format=custom --compress=6 --no-owner --no-privileges --lock-wait-timeout=10s \
  --schema=sciscape_private "${exclude[@]}" --file="${dump}" --dbname="${db_url}"
log "dump complete; checking database migration history"
[[ "$(database_info)" == "${info}" ]] || die "database migration state changed during the dump"

# Row counts from the archive itself (exactly what a restore will load).
log "counting rows in the dump archive"
counts="$("$(pg_tool pg_restore)" --data-only --file=- "${dump}" | awk '
  /^COPY sciscape_private\./ { split($2, a, "."); table = a[2]; n = 0; inside = 1; next }
  inside && /^\\\.$/ { printf "%s %d\n", table, n; inside = 0; next }
  inside { n++ }')"

log "writing backup metadata and checksum"
printf '%s\n' "${counts}" | python3 -I -c '
import json, os, sys
from datetime import datetime, timezone

manifest, info, checksum, dump, started, tool, *excluded = sys.argv[1:]
counts = {}
for line in sys.stdin.read().split("\n"):
    if line.strip():
        name, n = line.split()
        counts[name] = int(n)
context = {key: os.environ[key] for key in (
    "GITHUB_REPOSITORY", "GITHUB_WORKFLOW", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT",
    "GITHUB_EVENT_NAME", "SUPABASE_PROJECT_REF", "SCISCAPE_BACKUP_GIT_SHA",
    "SCISCAPE_BACKUP_KIND", "SCISCAPE_BACKUP_OBJECT_KEY",
) if os.environ.get(key)}
finished = datetime.now(timezone.utc)
with open(manifest, "w", encoding="utf-8") as out:
    json.dump({
        "format": "sciscape-backup/1", "schema": "sciscape_private", "dump": os.path.basename(dump),
        **json.loads(info), "sha256": checksum, "row_counts": counts, "dump_bytes": os.path.getsize(dump),
        "started_at": started, "finished_at": finished.isoformat(timespec="seconds"),
        "duration_seconds": round((finished - datetime.fromisoformat(started)).total_seconds(), 2),
        "pg_dump_version": tool, "excluded_table_data": excluded, "context": context,
    }, out, indent=2, sort_keys=True)
' "${meta}" "${info}" "$(sha256_file "${dump}")" "${dump}" "${started}" \
  "$("${dump_tool}" --version)" "${TRANSIENT_TABLES[@]}"
chmod 600 "${dump}" "${meta}"
log "wrote ${dump}"
printf '%s\n' "${dump}"
