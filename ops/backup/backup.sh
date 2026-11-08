#!/usr/bin/env bash
# Logical backup of sciscape_private (schema + data, transient tables' data
# excluded) in pg_dump custom format, plus a metadata file.
#
#   ops/backup/backup.sh --db-url URL --out-dir DIR
#
# Output: DIR/sciscape-<UTC timestamp>.dump and .json (migration version,
# per-table row counts read from the dump itself, SHA-256).
# Keep backups out of Git; store them encrypted in protected storage.
set -euo pipefail
# shellcheck source=SCRIPTDIR/../lib/common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/common.sh"

db_url=""
out_dir=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --db-url) db_url="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "${db_url}" && -n "${out_dir}" ]] || die "usage: $0 --db-url URL --out-dir DIR"
mkdir -p "${out_dir}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump="${out_dir}/sciscape-${stamp}.dump"
meta="${out_dir}/sciscape-${stamp}.json"
version="$(migration_version "${db_url}")"
[[ -n "${version}" ]] || die "target has no recorded migrations"

exclude=()
for table in "${TRANSIENT_TABLES[@]}"; do
  exclude+=("--exclude-table-data=sciscape_private.${table}")
done

log "dumping sciscape_private (migration ${version})"
"$(pg_tool pg_dump)" --format=custom --compress=6 --no-owner --no-privileges \
  --schema=sciscape_private "${exclude[@]}" --file="${dump}" --dbname="${db_url}"

# Row counts from the archive itself (exactly what a restore will load).
counts="$("$(pg_tool pg_restore)" --data-only --file=- "${dump}" | awk '
  /^COPY sciscape_private\./ { split($2, a, "."); table = a[2]; n = 0; inside = 1; next }
  inside && /^\\\.$/ { printf "%s %d\n", table, n; inside = 0; next }
  inside { n++ }')"

printf '%s\n' "${counts}" | python3 -I -c '
import json, sys
counts = {}
for line in sys.stdin.read().split("\n"):
    if line.strip():
        name, n = line.split()
        counts[name] = int(n)
json.dump({"format": "sciscape-backup/1", "dump": sys.argv[4], "migration_version": sys.argv[2],
           "sha256": sys.argv[3], "row_counts": counts}, open(sys.argv[1], "w"), indent=2, sort_keys=True)
' "${meta}" "${version}" "$(sha256_file "${dump}")" "$(basename "${dump}")"
chmod 600 "${dump}" "${meta}"
log "wrote ${dump}"
printf '%s\n' "${dump}"
