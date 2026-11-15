#!/usr/bin/env bash
# Temporary cluster only. Usage: benchmark_catalog.sh OUTPUT_DIR [SIZES] [REPEATS]
# Requires PostgreSQL 17, PostgREST, Python 3, and the original PR #41 commit.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
source "${here}/lib.sh"
out="${1:?output directory required}"
sizes="${2:-10000 50000}"
repeats="${3:-5}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-benchmark.XXXXXX")"
postgrest_pid=""
cleanup() {
  if [[ -n "$postgrest_pid" ]]; then kill "$postgrest_pid" 2>/dev/null || true; fi
  cluster_stop
  rm -rf "$work"
}
trap cleanup EXIT
cluster_start "$work/cluster"
prepare_database benchmark_template
apply_migrations benchmark_template > "$out/migrations.log"
git -C "${here}" show 1827e68cb069dc11fe6e15aa7fb9e199e64502f7:supabase/schemas/75_search.sql \
  | sed -n '/^create function sciscape_worker_v1.search_catalog/,$p' \
  | sed 's/sciscape_worker_v1.search_catalog(/sciscape_worker_v1.search_catalog_original(/' > "$work/original.sql"
psql_q benchmark_template -f "$work/original.sql"
for size in $sizes; do
  [[ "$size" =~ ^[0-9]+$ ]] || exit 2
  db="bench_${size}"
  "$(pg_bin createdb)" -T benchmark_template "$db"
  psql_q "$db" -f "$here/helpers.sql" > /dev/null
  psql_q "$db" -v size="$size" -f "$here/benchmark_catalog_seed.sql" > "$out/seed-${size}.log"
  rest_port="$(free_port)"
  cat > "$work/postgrest.conf" <<CONF
db-uri = "postgres://authenticator:authenticator@127.0.0.1:${PGPORT}/${db}"
db-schemas = "sciscape_catalog_v1, sciscape_worker_v1"
db-anon-role = "anon"
db-max-rows = 1000
server-host = "127.0.0.1"
server-port = ${rest_port}
CONF
  postgrest "$work/postgrest.conf" > "$out/postgrest-${size}.log" 2>&1 &
  postgrest_pid=$!
  for _ in $(seq 1 50); do
    if curl -fsS -o /dev/null "http://127.0.0.1:${rest_port}/"; then break; fi
    sleep 0.2
  done
  python3 -I "$here/benchmark_catalog.py" "$rest_port" "$size" "$repeats" | tee "$out/results-${size}.jsonl"
  kill "$postgrest_pid"
  wait "$postgrest_pid" 2>/dev/null || true
  postgrest_pid=""
done
