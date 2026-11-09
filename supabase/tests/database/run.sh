#!/usr/bin/env bash
# Database test suite: throwaway PostgreSQL 17 cluster with Supabase-like roles.
#
#   supabase/tests/database/run.sh [--keep] [--no-rest]
#
# Steps: apply migrations, check migrations == schemas, run SQL tests (each in
# a fresh database cloned from the migrated template), check SKIP LOCKED with
# two sessions, check scenario coverage, and test the catalog over PostgREST.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
source "${here}/lib.sh"

keep=0
rest=1
for arg in "$@"; do
  case "${arg}" in
    --keep) keep=1 ;;
    --no-rest) rest=0 ;;
    *) echo "usage: $0 [--keep] [--no-rest]" >&2; exit 2 ;;
  esac
done

work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-dbtest.XXXXXX")"
postgrest_pid=""
cleanup() {
  if [[ -n "${postgrest_pid}" ]]; then kill "${postgrest_pid}" 2>/dev/null || true; fi
  cluster_stop
  if [[ "${keep}" -eq 0 ]]; then rm -rf "${work}"; else echo "kept ${work}"; fi
}
trap cleanup EXIT

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

echo "== cluster"
cluster_start "${work}/cluster"
echo "  PostgreSQL $("$(pg_bin postgres)" --version | awk '{print $3}') on port ${PGPORT}"

echo "== migrations"
prepare_database template_migrated
apply_migrations template_migrated
pass "applied $(find "${SCISCAPE_SUPABASE_DIR}/migrations" -name '*.sql' | wc -l | tr -d ' ') migration(s)"

echo "== migrations vs schemas"
if schema_drift_check "${work}"; then pass "pg_dump --schema-only identical"; else fail "schema drift"; fi

echo "== SQL tests"
for test_file in "${here}"/sql/*.sql; do
  name="$(basename "${test_file}" .sql)"
  db="test_${name}"
  "$(pg_bin createdb)" -T template_migrated "${db}"
  psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
  if psql_q "${db}" -v fixtures="${here}/fixtures" -f "${test_file}" >"${work}/${name}.log" 2>&1; then
    pass "${name}"
  else
    fail "${name}"
    sed 's/^/        /' "${work}/${name}.log" | tail -20
  fi
done

echo "== concurrency"
db="test_skip_locked"
"$(pg_bin createdb)" -T template_migrated "${db}"
psql_q "${db}" -c "select sciscape_private.enqueue_job('source_recheck', 'source_recheck:a'), sciscape_private.enqueue_job('source_recheck', 'source_recheck:b')" >/dev/null
# Session A holds a row lock on job a; session B must skip it, not wait.
psql_q "${db}" -c "begin; select 1 from sciscape_private.jobs where work_key = 'source_recheck:a' for update; select pg_sleep(4); commit;" >/dev/null &
holder=$!
sleep 1
start_ms=$(python3 -I -c 'import time; print(int(time.time()*1000))')
claimed="$(psql_q "${db}" -At -c "select work_key from sciscape_private.claim_jobs('source_recheck', 2, 30)")"
elapsed=$(( $(python3 -I -c 'import time; print(int(time.time()*1000))') - start_ms ))
wait "${holder}"
if [[ "${claimed}" == "source_recheck:b" && "${elapsed}" -lt 2000 ]]; then
  pass "claim_jobs skips locked rows (${elapsed} ms)"
else
  fail "claim_jobs skip locked: claimed='${claimed}' elapsed=${elapsed}ms"
fi
# Revocation and admission on one key serialize on the signing_keys row.
psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
psql_q "${db}" -c "select t.add_claim('k-race', 'domain', 'race.example')" >/dev/null
psql_q "${db}" -c "begin; select sciscape_private.record_revocation(t.revocation('k-race'), t.sig('race')); select pg_sleep(2); commit;" >/dev/null &
holder=$!
sleep 0.5
result="$(psql_q "${db}" -At -c "select t.submit(t.make_pub('race', 'k-race'), p_claims => (select array_agg(id) from sciscape_private.account_claims)) ->> 'reason'")"
wait "${holder}"
if [[ "${result}" == "revoked_key" ]]; then
  pass "admission waits for concurrent revocation on the same key"
else
  fail "revocation/admission serialization: got '${result}'"
fi

# A renewal queued before expiry must recheck time after obtaining the row lock.
lease_token="$(psql_q "${db}" -At -c "select sciscape_private.acquire_verification_lock(repeat('a', 64), 2) ->> 'owner_token'")"
psql_q "${db}" -c "begin; select 1 from sciscape_private.verification_locks where publication_id = repeat('a', 64) for update; select pg_sleep(3); commit;" >/dev/null &
holder=$!
sleep 0.25
result="$(psql_q "${db}" -At -c "select sciscape_private.renew_verification_lock(repeat('a', 64), '${lease_token}'::uuid, 2)")"
wait "${holder}"
if [[ "${result}" == "f" ]]; then
  pass "queued renewal cannot resurrect an expired lease"
else
  fail "queued renewal revived expired ownership: got '${result}'"
fi

echo "== scenario coverage"
missing="$(python3 -I - "${here}/fixtures/scenarios.json" "${here}/sql/020_scenarios.sql" <<'PY'
import json, sys
ids = [s["id"] for s in json.load(open(sys.argv[1]))["scenarios"]]
text = open(sys.argv[2]).read()
print(" ".join(i for i in ids if f"-- scenario: {i} " not in text))
PY
)"
if [[ -z "${missing}" ]]; then pass "all $(python3 -I -c "import json,sys; print(len(json.load(open(sys.argv[1]))['scenarios']))" "${here}/fixtures/scenarios.json") fixture scenarios covered"; else fail "scenarios without tests: ${missing}"; fi
if [[ -n "${SCI_TEST_VECTORS:-}" && -d "${SCI_TEST_VECTORS}/scenario" ]]; then
  for dir in "${SCI_TEST_VECTORS}"/scenario/*/; do
    id="$(basename "${dir}")"
    if grep -q "\"id\": \"${id}\"" "${here}/fixtures/scenarios.json"; then :; else fail "fixture copy lacks scenario ${id}"; fi
  done
fi

if [[ "${rest}" -eq 1 ]]; then
  echo "== PostgREST"
  if ! command -v postgrest >/dev/null 2>&1; then
    fail "postgrest binary not found (use --no-rest to skip)"
  else
    db="test_rest"
    "$(pg_bin createdb)" -T template_migrated "${db}"
    psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
    psql_q "${db}" -f "${here}/rest_seed.sql" >/dev/null
    psql_q "${db}" -At -c "select jsonb_object_agg(name, value) from t.seed" >"${work}/seed.json"
    rest_port="$(free_port)"
    cat >"${work}/postgrest.conf" <<CONF
db-uri = "postgres://authenticator:authenticator@127.0.0.1:${PGPORT}/${db}"
db-schemas = "sciscape_catalog_v1, sciscape_worker_v1"
db-anon-role = "anon"
db-extra-search-path = "public"
db-max-rows = 1000
server-host = "127.0.0.1"
server-port = ${rest_port}
jwt-secret = "test-only-secret-at-least-thirty-two-characters"
CONF
    postgrest "${work}/postgrest.conf" >"${work}/postgrest.log" 2>&1 &
    postgrest_pid=$!
    for _ in $(seq 1 50); do
      if curl -fsS -o /dev/null "http://127.0.0.1:${rest_port}/" -H 'Accept-Profile: sciscape_catalog_v1' 2>/dev/null; then break; fi
      sleep 0.2
    done
    if python3 -I "${here}/rest_test.py" "http://127.0.0.1:${rest_port}" "${work}/seed.json"; then
      pass "PostgREST catalog contract"
    else
      fail "PostgREST catalog contract"
      tail -20 "${work}/postgrest.log"
    fi
  fi
fi

echo
if [[ "${failures}" -eq 0 ]]; then
  echo "database tests: all passed"
else
  echo "database tests: ${failures} failure(s)"
  exit 1
fi
