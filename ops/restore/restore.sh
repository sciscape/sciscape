#!/usr/bin/env bash
# Restore records into a fresh database that already has the same migrations
# applied (supabase db push, or supabase/tests/database/lib.sh locally).
#
#   ops/restore/restore.sh --db-url URL --dump FILE.dump      # from backup.sh
#   ops/restore/restore.sh --db-url URL --checkpoint DIR      # from checkpoint.sh
#
# The restore runs in one transaction: it refuses a target whose record tables
# hold data (settings excepted, replaced by the backup's), loads every table
# including block_events (blocks are preserved), rebuilds derived data, resets
# identity sequences, and verifies row counts before committing.
set -euo pipefail
# shellcheck source=SCRIPTDIR/../lib/common.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/common.sh"

db_url=""
dump=""
checkpoint=""
allow_version_mismatch=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --db-url) db_url="$2"; shift 2 ;;
    --dump) dump="$2"; shift 2 ;;
    --checkpoint) checkpoint="$2"; shift 2 ;;
    --allow-version-mismatch) allow_version_mismatch=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ -n "${db_url}" ]] || die "--db-url is required"
if [[ -n "${dump}" && -n "${checkpoint}" ]] || [[ -z "${dump}" && -z "${checkpoint}" ]]; then
  die "give exactly one of --dump or --checkpoint"
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-restore.XXXXXX")"
trap 'rm -rf "${work}"' EXIT

# Source metadata: migration version and expected row counts ("table rows" lines).
if [[ -n "${dump}" ]]; then
  [[ -f "${dump}" ]] || die "dump not found: ${dump}"
  meta="${dump%.dump}.json"
  [[ -f "${meta}" ]] || die "metadata not found: ${meta}"
  expected_sha="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["sha256"])' "${meta}")"
  [[ "$(sha256_file "${dump}")" == "${expected_sha}" ]] || die "dump checksum mismatch"
  source_version="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["migration_version"])' "${meta}")"
  python3 -I -c 'import json,sys
for t, n in sorted(json.load(open(sys.argv[1]))["row_counts"].items()): print(t, n)' "${meta}" >"${work}/expected"
else
  manifest="${checkpoint}/manifest.json"
  [[ -f "${manifest}" ]] || die "manifest not found: ${manifest}"
  python3 -I - "${checkpoint}" <<'PY' || die "checkpoint checksum mismatch"
import hashlib, json, os, sys
d = sys.argv[1]
for t in json.load(open(os.path.join(d, "manifest.json")))["tables"]:
    with open(os.path.join(d, t["file"]), "rb") as f:
        if hashlib.sha256(f.read()).hexdigest() != t["sha256"]:
            sys.exit(f"bad checksum: {t['file']}")
PY
  source_version="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["migration_version"])' "${manifest}")"
  python3 -I -c 'import json,sys
for t in json.load(open(sys.argv[1]))["tables"]: print(t["table"], t["rows"])' "${manifest}" >"${work}/expected"
fi

target_version="$(migration_version "${db_url}")"
if [[ "${source_version}" != "${target_version}" && "${allow_version_mismatch}" -eq 0 ]]; then
  die "migration version mismatch: backup ${source_version}, target ${target_version}"
fi

# Build the load script.
load="${work}/load.sql"
{
  echo "begin;"
  echo "set local search_path = '';"
  # Replace only unmodified migration grants inside the restore transaction.
  # The backup may have already retired either one. All other grants remain subject to
  # the normal empty-target guard. A referenced grant cannot be deleted.
  cat <<'SQL'
delete from sciscape_private.rating_grants
 where (id, key_x, rater_name) in (
   ('0c00133d-0693-4330-960e-3f2b4620f407', 'Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY', 'Discovery Rater'),
   ('105a149f-a449-4dd7-bffd-cab707431b69', 'jaBl6dC9dH19q73VBwSSwYF7L0UF_aeoT0XZaDlb6tI', 'Discovery Rater (replicate)')
 )
   and rubric = 'discovery/0.1'
   and retired_at is null;
SQL
  # Refuse non-empty targets (settings rows come from migrations and are replaced).
  echo "do \$\$ declare n bigint; begin"
  for table in "${RECORD_TABLES[@]}" "${TRANSIENT_TABLES[@]}"; do
    [[ "${table}" == "settings" || "${table}" == "catalog_totals_cache" || "${table}" == "catalog_contributors_cache" || "${table}" == "campaign_field_totals_cache" || "${table}" == "campaign_field_activity_cache" || "${table}" == "homepage_feed_cache" || "${table}" == "homepage_byline_dirty" || "${table}" == "catalog_snapshot_dirty" || "${table}" == "campaign_fields" || "${table}" == "campaign_field_subjects" ]] && continue
    echo "  select count(*) into n from sciscape_private.${table}; if n > 0 then raise exception 'target table sciscape_private.${table} is not empty'; end if;"
  done
  echo "end \$\$;"
  echo "truncate sciscape_private.settings, sciscape_private.campaign_field_subjects, sciscape_private.campaign_fields;"
} >"${load}"

if [[ -n "${dump}" ]]; then
  # One table at a time in foreign-key order (pg_restore --data-only sorts by
  # name). pg_restore output sets session state; keep it inside our transaction.
  while read -r table _rows; do
    "$(pg_tool pg_restore)" --data-only --no-owner --no-privileges --schema=sciscape_private \
      --table="${table}" --file="${work}/${table}.sql" "${dump}"
    grep -v -E '^(SELECT pg_catalog.set_config\(.search_path|\\restrict|\\unrestrict)' "${work}/${table}.sql" >>"${load}"
  done < <(for t in "${RECORD_TABLES[@]}"; do grep "^${t} " "${work}/expected" || true; done)
  echo "set local search_path = '';" >>"${load}"
else
  while read -r table _rows; do
    cols="$(python3 -I -c 'import json,sys
m = json.load(open(sys.argv[1]))
print(",".join(next(t["columns"] for t in m["tables"] if t["table"] == sys.argv[2])))' "${checkpoint}/manifest.json" "${table}")"
    echo "\\copy sciscape_private.${table} (${cols}) from '$(cd "${checkpoint}" && pwd)/${table}.csv' with (format csv, header true)" >>"${load}"
  done <"${work}/expected"
fi

{
  # Identity sequences continue after restored ids.
  for table in account_claims timestamp_proofs block_events jobs campaign_editorial_events; do
    echo "select setval(pg_get_serial_sequence('sciscape_private.${table}', 'id'), coalesce((select max(id) from sciscape_private.${table}), 0) + 1, false);"
  done
  echo "select sciscape_private.rebuild_derived();"
  # Restores start with a fresh D1 index and seed it from the restored catalog.
  echo "truncate sciscape_private.search_index_pending;"
  # Derived caches: rebuild from restored records and blocks in dependency order.
  echo "select sciscape_private.refresh_active_blocks();"
  echo "select sciscape_private.refresh_citation_edges(null);"
  echo "select sciscape_private.refresh_citation_counts(null);"
  echo "select sciscape_private.refresh_vote_counts(null);"
  echo "select sciscape_private.refresh_campaign_graph();"
  # Discard the empty target's seeded snapshot and rebuild from restored records.
  echo "update sciscape_private.catalog_totals_cache set updated_at = null;"
  echo "select sciscape_private.refresh_catalog_totals();"
  echo "update sciscape_private.catalog_contributors_cache set updated_at = null;"
  echo "select sciscape_private.refresh_catalog_contributors();"
  echo "update sciscape_private.campaign_field_totals_cache set updated_at = null;"
  echo "select sciscape_private.refresh_campaign_field_totals();"
  echo "update sciscape_private.campaign_field_activity_cache set updated_at = null;"
  echo "select sciscape_private.refresh_campaign_field_activity();"
  echo "update sciscape_private.homepage_feed_cache set updated_at = null;"
  echo "select sciscape_private.refresh_homepage_feed();"
  # Verify counts inside the transaction; any mismatch aborts the restore.
  echo "do \$\$ declare n bigint; begin"
  while read -r table rows; do
    echo "  select count(*) into n from sciscape_private.${table}; if n <> ${rows} then raise exception 'row count mismatch for ${table}: expected ${rows}, got %', n; end if;"
  done <"${work}/expected"
  echo "end \$\$;"
  echo "commit;"
} >>"${load}"

log "restoring into target (migration ${target_version})"
psql_url "${db_url}" -f "${load}" >/dev/null

# Report.
while read -r table rows; do
  printf '%-18s %8s rows\n' "${table}" "${rows}"
done <"${work}/expected"
active="$(psql_url "${db_url}" -At -c "select count(*) from sciscape_private.active_blocks")"
log "restore verified; active blocks preserved: ${active}"
