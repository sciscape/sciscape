#!/usr/bin/env bash
# Optional checkpoint export: one CSV per record table from a single
# REPEATABLE READ snapshot, plus manifest.json. Excludes verification_locks,
# rate_limits, generated columns, and derived columns (publications.metadata).
#
#   ops/backup/checkpoint.sh --db-url URL --out-dir DIR [--upload s3://bucket/prefix]
#
# --upload copies DIR to R2 with the AWS CLI; set R2_ENDPOINT
# (https://<account>.r2.cloudflarestorage.com) and AWS_* credentials of an R2
# token limited to the checkpoint bucket. Format: docs/data.md.
set -euo pipefail
# shellcheck source=SCRIPTDIR/../lib/common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/common.sh"

db_url=""
out_dir=""
upload=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --db-url) db_url="$2"; shift 2 ;;
    --out-dir) out_dir="$2"; shift 2 ;;
    --upload) upload="$2"; shift 2 ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "${db_url}" && -n "${out_dir}" ]] || die "usage: $0 --db-url URL --out-dir DIR [--upload s3://bucket/prefix]"
mkdir -p "${out_dir}"
out_dir="$(cd "${out_dir}" && pwd)"

# Exported columns: stored, non-generated, non-derived.
table_columns() {
  psql_url "${db_url}" -At -c "
    select string_agg(quote_ident(c.column_name), ',' order by c.ordinal_position)
      from information_schema.columns c
     where c.table_schema = 'sciscape_private' and c.table_name = '$1'
       and c.is_generated = 'NEVER'
       and not (c.table_name = 'publications' and c.column_name = 'metadata')"
}

script="${out_dir}/.export.sql"
{
  echo "begin isolation level repeatable read read only;"
  echo "select coalesce(max(version), '') as version from supabase_migrations.schema_migrations \\gset"
  echo "\\o ${out_dir}/migration_version.txt"
  echo "select :'version';"
  echo "\\o"
  for table in "${RECORD_TABLES[@]}"; do
    cols="$(table_columns "${table}")"
    [[ -n "${cols}" ]] || die "table not found: sciscape_private.${table}"
    pk="$(psql_url "${db_url}" -At -c "select string_agg(quote_ident(a.attname), ',' order by array_position(i.indkey, a.attnum))
      from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = 'sciscape_private.${table}'::regclass and i.indisprimary")"
    echo "\\copy (select ${cols} from sciscape_private.${table} order by ${pk}) to '${out_dir}/${table}.csv' with (format csv, header true)"
    echo "\\o ${out_dir}/${table}.count"
    echo "select count(*) from sciscape_private.${table};"
    echo "\\o"
  done
  echo "commit;"
} >"${script}"

log "exporting checkpoint to ${out_dir}"
psql_url "${db_url}" -At -f "${script}" >/dev/null
rm -f "${script}"

python3 -I - "${out_dir}" "${RECORD_TABLES[@]}" <<'PY'
import hashlib, json, os, sys
out, tables = sys.argv[1], sys.argv[2:]
entries = []
for t in tables:
    with open(os.path.join(out, f"{t}.count")) as f:
        count = int(f.read().strip())
    os.remove(os.path.join(out, f"{t}.count"))
    path = os.path.join(out, f"{t}.csv")
    with open(path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    with open(path, newline="") as f:
        header = f.readline().strip().split(",")
    entries.append({"table": t, "file": f"{t}.csv", "rows": count, "sha256": digest, "columns": header})
with open(os.path.join(out, "migration_version.txt")) as f:
    version = f.read().strip()
os.remove(os.path.join(out, "migration_version.txt"))
manifest = {"format": "sciscape-checkpoint/1", "schema": "sciscape_private", "migration_version": version,
            "excluded": ["verification_locks", "rate_limits", "generated columns", "publications.metadata"],
            "tables": entries}
with open(os.path.join(out, "manifest.json"), "w") as f:
    json.dump(manifest, f, indent=2)
PY
chmod 600 "${out_dir}"/*

if [[ -n "${upload}" ]]; then
  require_cmd aws
  [[ -n "${R2_ENDPOINT:-}" ]] || die "R2_ENDPOINT is required for --upload"
  log "uploading to ${upload}"
  aws s3 cp --recursive --endpoint-url "${R2_ENDPOINT}" "${out_dir}" "${upload%/}/$(basename "${out_dir}")/"
fi
printf '%s\n' "${out_dir}/manifest.json"
