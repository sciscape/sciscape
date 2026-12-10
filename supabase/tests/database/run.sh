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

# A renewal or save queued before expiry must recheck time after the row lock.
lease_id="$(psql_q "${db}" -Atc "select (t.make_pub('queued-save', 'queued-save-key')).id")"
lease_token="$(psql_q "${db}" -Atc "select sciscape_private.acquire_verification_lock('${lease_id}', 2) ->> 'owner_token'")"
psql_q "${db}" -c "begin; select 1 from sciscape_private.verification_locks where publication_id = '${lease_id}' for update; select pg_sleep(3); commit;" >/dev/null &
holder=$!
sleep 0.25
psql_q "${db}" -Atc "
  select sciscape_private.record_submission('${lease_token}'::uuid, p.id, p.manifest, p.signature, p.sci_json,
    'test', '[{\"descriptor\":\"https://archive.example/archive.json\"}]'::jsonb) #>> '{error,code}'
  from t.make_pub('queued-save', 'queued-save-key') p;" >"${work}/queued-save.log" 2>&1 &
save_writer=$!
result="$(psql_q "${db}" -Atc "select sciscape_private.renew_verification_lock('${lease_id}', '${lease_token}'::uuid, 2)")"
wait "${holder}"
if [[ "${result}" == "f" ]]; then
  pass "queued renewal cannot resurrect an expired lease"
else
  fail "queued renewal revived expired ownership: got '${result}'"
fi
if wait "${save_writer}" && [[ "$(cat "${work}/queued-save.log")" == verification_lock_lost ]]; then
  pass "queued submission cannot save on an expired lease"
else
  fail "queued submission accepted an expired lease"
  cat "${work}/queued-save.log"
fi

# A committed block must be visible to admission after it waits on the policy
# lock. A skipped admission must not leave any derived citation edges.
psql_q "${db}" -c "select t.add_claim('citation-block-race', 'domain', 'citation-block-race.example')" >/dev/null
PGAPPNAME=citation_block_holder psql_q "${db}" -c "
  begin;
  select sciscape_private.block('key', t.key_x('citation-block-race'), 'concurrent block', 'test');
  select pg_sleep(2);
  commit;" >/dev/null &
holder=$!
block_held=f
for _ in $(seq 1 40); do
  block_held="$(psql_q "${db}" -Atc "select exists (select 1 from pg_stat_activity where application_name='citation_block_holder' and wait_event='PgSleep')")"
  [[ "${block_held}" == t ]] && break
  sleep 0.05
done
result="$(psql_q "${db}" -Atc "
  select t.submit(t.make_pub('citation-block-paper', 'citation-block-race'),
    p_claims => (select array_agg(id) from sciscape_private.account_claims where key_x = t.key_x('citation-block-race'))) ->> 'reason'")"
wait "${holder}"
if [[ "${block_held}" == t && "${result}" == "key_blocked" ]]; then
  pass "admission sees the block committed while it waited on citation policy"
else
  fail "citation policy race: admission reason='${result}', blocker reached gate='${block_held}'"
fi

echo "== totals refresh concurrency"
db="test_totals_concurrency"
"$(pg_bin createdb)" -T template_migrated "${db}"
psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
psql_q "${db}" <<'SQL' >/dev/null
select t.admit('before-refresh', 'k-before-refresh');
select t.refresh_totals();
update sciscape_private.catalog_totals_cache set updated_at = null;
-- Gate the count itself, after its MVCC snapshot has been acquired.
create function t.pause_totals() returns boolean language plpgsql volatile as $$
begin
  perform pg_advisory_xact_lock(761626110);
  return true;
end $$;
create or replace view sciscape_private.visible_catalog as
select id, key_x, accepted_at from sciscape_private.visible_publications
where accepted_at is not null and t.pause_totals();
SQL
psql_q "${db}" -c "begin; select pg_advisory_xact_lock(761626110); select pg_sleep(4); commit;" >/dev/null &
holder=$!
# Wait for the gate rather than assuming process startup ordering.
for _ in $(seq 1 50); do
  [[ "$(psql_q "${db}" -At -c "select exists (select 1 from pg_locks where locktype='advisory' and objid=761626110 and granted)")" == t ]] && break
  sleep 0.05
done
PGAPPNAME=sciscape-totals-refresh psql_q "${db}" -At -c "select sciscape_private.refresh_catalog_totals()" >"${work}/totals-refresh.log" 2>&1 &
refresher=$!
waiting=f
for _ in $(seq 1 50); do
  waiting="$(psql_q "${db}" -At -c "select exists (select 1 from pg_stat_activity where application_name='sciscape-totals-refresh' and wait_event='advisory')")"
  [[ "${waiting}" == t ]] && break
  sleep 0.05
done
if [[ "${waiting}" == t ]]; then
  # Both operations must complete while the counting session is still blocked.
  competing="$(PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -At -c "select sciscape_private.refresh_catalog_totals()")"
  old_count="$(PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -At -c "select publications from sciscape_catalog_v1.totals")"
  if [[ "${competing}" == f && "${old_count}" == 1 ]]; then
    pass "concurrent refresh skips and readers keep previous snapshot"
  else
    fail "concurrent refresh or snapshot read: refresh=${competing}, count=${old_count}"
  fi
  if PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -c "select t.admit('during-refresh', 'k-during-refresh')" >/dev/null; then
    pass "submissions continue while totals are being counted"
  else
    fail "totals count blocked a submission"
  fi
else
  fail "totals refresher did not reach the count gate"
fi
wait "${holder}"
if wait "${refresher}"; then
  state="$(psql_q "${db}" -At -c "select publications = 1 and exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog') from sciscape_private.catalog_totals_cache")"
  if [[ "${state}" == t ]]; then pass "in-flight invalidation remains dirty"; else fail "in-flight invalidation was lost"; fi
  psql_q "${db}" -c "select t.refresh_totals()" >/dev/null
  count="$(psql_q "${db}" -At -c "select publications from sciscape_catalog_v1.totals")"
  if [[ "${count}" == 2 ]]; then pass "next refresh includes concurrent admission"; else fail "concurrent admission missing from totals"; fi
else
  fail "totals refresh failed"
  cat "${work}/totals-refresh.log"
fi

# A newer writer can commit and be counted while an older writer is still open.
PGAPPNAME=sciscape-older-admission psql_q "${db}" -c \
  "begin; select t.admit('older-admission', 'k-older-admission'); select pg_sleep(4); commit;" >/dev/null &
older_writer=$!
waiting=f
for _ in $(seq 1 50); do
  waiting="$(psql_q "${db}" -Atc "select exists (select 1 from pg_stat_activity where application_name='sciscape-older-admission' and wait_event='PgSleep')")"
  [[ "${waiting}" == t ]] && break
  sleep 0.05
done
if [[ "${waiting}" == t ]] && PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -c \
     "select t.admit('newer-admission', 'k-newer-admission')" >/dev/null; then
  pass "unrelated admissions do not share a dirty row lock"
  psql_q "${db}" -c "select t.refresh_totals()" >/dev/null
  count="$(psql_q "${db}" -Atc "select publications from sciscape_catalog_v1.totals")"
  if [[ "${count}" == 3 ]]; then pass "refresh counts only committed admissions"; else fail "unexpected count ${count}"; fi
else
  fail "newer admission did not complete alongside an older writer"
fi
wait "${older_writer}"
psql_q "${db}" -c "select t.refresh_totals()" >/dev/null
count="$(psql_q "${db}" -Atc "select publications from sciscape_catalog_v1.totals")"
if [[ "${count}" == 4 ]]; then pass "out-of-order commit remains pending"; else fail "older commit was lost"; fi

echo "== concurrent citation visibility"
db="test_citation_visibility"
"$(pg_bin createdb)" -T template_migrated "${db}"
psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
psql_q "${db}" >/dev/null <<'SQL'
select t.admit('contended-source', 'contended-key');
select sciscape_private.block('account', 'domain:blocked.example', 'test', 'op');
SQL
# A retained claim can change visibility during administrative imports. Hold
# its transaction open while another session adds a citation to the source.
PGAPPNAME=sciscape-citation-claim psql_q "${db}" -c "
  begin;
  insert into sciscape_private.account_claims (key_x, account_type, account_id, claim, signature, expires_at)
  values (t.key_x('contended-key'), 'domain', 'blocked.example',
          t.claim('contended-key', 'domain', 'blocked.example'), t.sig('blocked-claim'), now() + interval '30 days');
  select pg_sleep(4);
  commit;" >"${work}/citation-claim.log" 2>&1 &
claim_writer=$!
waiting=f
for _ in $(seq 1 50); do
  waiting="$(psql_q "${db}" -Atc "select exists (select 1 from pg_stat_activity where application_name='sciscape-citation-claim' and wait_event='PgSleep')")"
  [[ "${waiting}" == t ]] && break
  sleep 0.05
done
if [[ "${waiting}" == t ]] && PGOPTIONS='-c statement_timeout=12000' psql_q "${db}" -c "
  insert into sciscape_private.citations (source_id, position, target, target_key)
  select id, 0, 'sci:sha256:' || repeat('a', 64), 'sci:sha256:' || repeat('a', 64)
  from sciscape_private.publications;" >/dev/null && wait "${claim_writer}"; then
  if [[ "$(psql_q "${db}" -Atc "select (select count(*) from sciscape_private.citations) = 1
    and not exists (select 1 from sciscape_private.visible_catalog)
    and not exists (select 1 from sciscape_private.citation_edges)")" == t ]]; then
    pass "concurrent claim visibility and citation writes leave no stale edge"
  else
    fail "a concurrent citation left an edge from a hidden source"
  fi
else
  fail "concurrent citation visibility setup or write failed"
  cat "${work}/citation-claim.log"
fi

echo "== campaign activity refresh concurrency"
db="test_campaign_activity_concurrency"
"$(pg_bin createdb)" -T template_migrated "${db}"
psql_q "${db}" -f "${here}/helpers.sql" >/dev/null
psql_q "${db}" >/dev/null <<'SQL'
do $$
declare
  campaign t.pub := t.admit('racing-campaign', 'racing-owner',
    '{"categories":[{"scheme":"sciscape","code":"campaign"},{"scheme":"arxiv","code":"astro-ph.EP"}]}');
  target text := 'sci:sha256:' || campaign.id;
begin
  perform t.admit('racing-paper', 'racing-author',
    jsonb_build_object('citations', jsonb_build_array(jsonb_build_object('target', target))),
    p_target_keys => array[target]);
  perform sciscape_private.refresh_campaign_field_activity();
end $$;
update sciscape_private.campaign_field_activity_cache set updated_at = now() - interval '6 minutes';
-- Pause only the refresh after its statement snapshot is established.
alter function sciscape_private.compute_campaign_field_activity(timestamptz) rename to test_compute_activity;
create function t.pause_activity(p_as_of timestamptz) returns timestamptz language plpgsql as $$
begin
  perform pg_advisory_xact_lock(761626111);
  return p_as_of;
end $$;
create function sciscape_private.compute_campaign_field_activity(p_as_of timestamptz)
returns jsonb language sql stable as $$
  select sciscape_private.test_compute_activity(t.pause_activity(p_as_of))
$$;
SQL
PGAPPNAME=sciscape-activity-gate psql_q "${db}" -c "select pg_advisory_xact_lock(761626111); select pg_sleep(4);" >/dev/null &
holder=$!
for _ in $(seq 1 50); do
  [[ "$(psql_q "${db}" -Atc "select exists (select 1 from pg_stat_activity where application_name='sciscape-activity-gate' and wait_event='PgSleep')")" == t ]] && break
  sleep 0.05
done
PGAPPNAME=sciscape-activity-refresh psql_q "${db}" -Atc "select sciscape_private.refresh_campaign_field_activity()" >"${work}/activity-refresh.log" 2>&1 &
refresher=$!
waiting=f
for _ in $(seq 1 50); do
  waiting="$(psql_q "${db}" -Atc "select exists (select 1 from pg_stat_activity where application_name='sciscape-activity-refresh' and wait_event='advisory')")"
  [[ "${waiting}" == t ]] && break
  sleep 0.05
done
if [[ "${waiting}" == t ]] &&
    [[ "$(PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -Atc "select sciscape_private.refresh_campaign_field_activity()")" == f ]] &&
    PGOPTIONS='-c statement_timeout=1000' psql_q "${db}" -c "select sciscape_private.block('key', t.key_x('racing-owner'), 'test', 'op')" >/dev/null; then
  pass "competing activity refresh skips and moderation can commit during the count"
else
  fail "activity refresh did not permit a competing read or moderation"
fi
wait "${holder}"
if wait "${refresher}" &&
    [[ "$(psql_q "${db}" -Atc "select sciscape_worker_v1.campaign_field_activity(5) is null and fields #>> '{0,papers}' = '1' from sciscape_private.campaign_field_activity_cache")" == t ]]; then
  pass "a moderation change committed mid-refresh keeps the older result withdrawn"
else
  fail "activity refresh exposed or lost the in-flight moderation change"
  cat "${work}/activity-refresh.log"
fi
psql_q "${db}" -c "select sciscape_private.refresh_campaign_field_activity()" >/dev/null
if [[ "$(psql_q "${db}" -Atc "select sciscape_worker_v1.campaign_field_activity(5) -> 'fields' = '[]'::jsonb")" == t ]]; then
  pass "next activity refresh excludes the blocked campaign"
else
  fail "activity did not recover after moderation"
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
