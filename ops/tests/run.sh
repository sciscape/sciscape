#!/usr/bin/env bash
# Ops tests against a throwaway local PostgreSQL cluster:
#   1. backup -> restore round trip (pg_dump format), blocks preserved
#   2. checkpoint export -> restore round trip
#   3. restore guards (non-empty target, checksum, version mismatch)
#   4. deploy guards (dirty tree, production confirmation, secrets location)
#   5. cron queue guards (production scheduled SQL, stubbed HTTP)
#   6. shellcheck, when installed (or SHELLCHECK=/path/to/shellcheck)
#
#   ops/tests/run.sh [--keep]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ops="$(cd "${here}/.." && pwd)"
repo="$(cd "${ops}/.." && pwd)"
dbtests="${repo}/supabase/tests/database"
# shellcheck source=SCRIPTDIR/../../supabase/tests/database/lib.sh
source "${dbtests}/lib.sh"

keep=0
[[ "${1:-}" == "--keep" ]] && keep=1
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-opstest.XXXXXX")"
cleanup() {
  cluster_stop
  if [[ "${keep}" -eq 0 ]]; then rm -rf "${work}"; else echo "kept ${work}"; fi
}
trap cleanup EXIT

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }
url() { printf 'postgresql://postgres@%s:%s/%s' "${PGHOST}" "${PGPORT}" "$1"; }
fingerprint() { psql_q "$1" -At -F ' ' -f "${here}/fingerprint.sql"; }
migrated_db() { prepare_database "$1"; apply_migrations "$1"; }

echo "== cluster"
cluster_start "${work}/cluster"
migrated_db source
psql_q source -f "${dbtests}/helpers.sql" >/dev/null
psql_q source -f "${here}/seed.sql" >/dev/null
fingerprint source >"${work}/source.fp"
pass "seeded source database"

echo "== backup -> restore (pg_dump)"
dump="$("${ops}/backup/backup.sh" --db-url "$(url source)" --out-dir "${work}/backups" 2>"${work}/backup.log")"
if [[ -f "${dump}" && -f "${dump%.dump}.json" ]]; then pass "backup written"; else fail "backup"; cat "${work}/backup.log"; fi
if python3 -I -c 'import json,sys; c=json.load(open(sys.argv[1]))["row_counts"]; excluded={"verification_locks", "rate_limits", "catalog_totals_cache", "catalog_contributors_cache", "campaign_field_totals_cache", "campaign_field_activity_cache", "homepage_feed_cache", "homepage_byline_dirty", "catalog_snapshot_dirty", "catalog_search_vectors", "search_index_pending", "discovery_order"}; sys.exit(0 if excluded.isdisjoint(c) and c["block_events"] == 4 else 1)' "${dump%.dump}.json"; then
  pass "metadata counts exclude transient tables"
else
  fail "metadata counts"
fi
migrated_db restored
if "${ops}/restore/restore.sh" --db-url "$(url restored)" --dump "${dump}" >"${work}/restore.log" 2>&1; then
  pass "restore completed"
else
  fail "restore"; cat "${work}/restore.log"
fi
fingerprint restored >"${work}/restored.fp"
if diff -u "${work}/source.fp" "${work}/restored.fp"; then pass "records, blocks, and catalog identical after restore"; else fail "fingerprint mismatch (dump)"; fi
if [[ "$(psql_q restored -At -c "select (select count(*) from sciscape_private.verification_locks) + (select count(*) from sciscape_private.rate_limits)")" == "0" ]]; then
  pass "transient tables not restored"
  if [[ "$(psql_q restored -At -c "select (c.publications = (select count(*) from sciscape_private.visible_catalog)) and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'catalog') and c.updated_at is not null from sciscape_private.catalog_totals_cache c")" == t ]]; then
    pass "restored totals snapshot rebuilt from records"
  else
    fail "restored totals snapshot stale or dirty"
  fi
else
  fail "transient tables restored"
fi
if [[ "$(psql_q restored -At -c "select fields.paper_counts->>'physics' = '1' and fields.paper_counts = sciscape_private.campaign_field_paper_counts() and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot = 'campaign_fields') and fields.updated_at is not null from sciscape_private.campaign_field_totals_cache fields")" == t ]]; then
  pass "restored field totals snapshot rebuilt from records"
else
  fail "restored field totals snapshot stale or dirty"
fi
if [[ "$(psql_q restored -At -c "select sciscape_worker_v1.catalog_contributors() = (select contributors from sciscape_private.compute_catalog_contributors()) and not exists (select 1 from sciscape_private.catalog_snapshot_dirty where snapshot in ('contributors', 'contributors_visibility'))")" == t ]]; then
  pass "restored contributor snapshot rebuilt from records"
else
  fail "restored contributor snapshot stale or dirty"
fi
if [[ "$(psql_q restored -At -c "select sciscape_worker_v1.campaign_field_activity(5) is not null and fields = sciscape_private.compute_campaign_field_activity(updated_at) from sciscape_private.campaign_field_activity_cache")" == t ]]; then
  pass "restored campaign activity snapshot rebuilt from records"
else
  fail "restored campaign activity snapshot unavailable or stale"
fi
if [[ "$(psql_q restored -At -c "select sciscape_worker_v1.homepage_feed(updated_at) is not null from sciscape_private.homepage_feed_cache")" == t ]]; then
  pass "restored homepage feed rebuilt from records"
else
  fail "restored homepage feed unavailable"
fi
if [[ "$(psql_q restored -At -c "select state from sciscape_private.publication_visibility v join sciscape_private.account_claims c on c.key_x = v.key_x, lateral (select coalesce(v.blocked_by, 'visible') as state) s where c.account_id = 'evil.example'")" == "key" ]]; then
  pass "account block preserved through restore"
else
  fail "account block not preserved"
fi
if psql_q restored -At -c "select sciscape_private.block('key', '$(psql_q restored -At -c "select x from sciscape_private.signing_keys order by x limit 1")', 'post-restore', 'op') ->> 'event_id'" >/dev/null 2>&1; then
  pass "identity sequences continue after restore"
else
  fail "identity sequence collision after restore"
fi
if "${ops}/restore/restore.sh" --db-url "$(url restored)" --dump "${dump}" >/dev/null 2>&1; then
  fail "restore into non-empty target was allowed"
else
  pass "restore refuses non-empty target"
fi

echo "== checkpoint -> restore"
manifest="$("${ops}/backup/checkpoint.sh" --db-url "$(url source)" --out-dir "${work}/checkpoint" 2>"${work}/checkpoint.log")" || { fail "checkpoint"; cat "${work}/checkpoint.log"; }
if [[ -f "${manifest}" ]] && ! compgen -G "${work}/checkpoint/*verification_locks*" >/dev/null \
   && ! compgen -G "${work}/checkpoint/*rate_limits*" >/dev/null; then
  pass "checkpoint written without transient tables"
else
  fail "checkpoint contents"
fi
if ! head -1 "${work}/checkpoint/publications.csv" | grep -q -E 'metadata|search_text'; then
  pass "checkpoint omits derived columns"
else
  fail "checkpoint includes derived columns"
fi
migrated_db from_checkpoint
if "${ops}/restore/restore.sh" --db-url "$(url from_checkpoint)" --checkpoint "${work}/checkpoint" >"${work}/restore2.log" 2>&1; then
  pass "checkpoint restore completed"
else
  fail "checkpoint restore"; cat "${work}/restore2.log"
fi
fingerprint from_checkpoint >"${work}/checkpoint.fp"
if diff -u "${work}/source.fp" "${work}/checkpoint.fp"; then pass "checkpoint restore identical (derived data rebuilt)"; else fail "fingerprint mismatch (checkpoint)"; fi

echo "== restore guards"
cp -R "${work}/checkpoint" "${work}/tampered"
printf 'x' >>"${work}/tampered/block_events.csv"
migrated_db guard
if "${ops}/restore/restore.sh" --db-url "$(url guard)" --checkpoint "${work}/tampered" >/dev/null 2>&1; then
  fail "tampered checkpoint accepted"
else
  pass "tampered checkpoint rejected"
fi
psql_q guard -c "insert into supabase_migrations.schema_migrations (version, name) values ('29990101000000', 'future')"
if "${ops}/restore/restore.sh" --db-url "$(url guard)" --dump "${dump}" >/dev/null 2>&1; then
  fail "migration version mismatch accepted"
else
  pass "migration version mismatch rejected"
fi
if [[ "$(psql_q guard -At -c "select count(*) from sciscape_private.publications")" == "0" ]]; then
  pass "failed restores leave target untouched"
else
  fail "failed restore left data"
fi

echo "== cron queue guards"
migrated_db cron_guard
# Run the actual scheduled commands without requiring hosted extensions locally.
python3 - "${ops}/deploy/cron.sql" "${work}/schedules.sql" "${work}/extensions.sql" <<'PY'
import pathlib
import re
import sys

sql = pathlib.Path(sys.argv[1]).read_text()
schedules = re.findall(r"select cron\.schedule\(.*?\$job\$\);", sql, re.S)
assert len(schedules) == 9, "expected all nine production schedules"
pathlib.Path(sys.argv[2]).write_text("\n".join(schedules))
extensions = re.findall(r"do \$extensions\$.*?\$extensions\$;", sql, re.S)
assert len(extensions) == 1, "expected extension bootstrap block"
# Exercise the same bootstrap with standard local extensions instead of hosted ones.
bootstrap = extensions[0].replace('pg_cron', 'hstore').replace('pg_net', 'pg_trgm').replace('supabase_vault', 'pgcrypto')
pathlib.Path(sys.argv[3]).write_text(bootstrap)
PY
prepare_database cron_extensions
psql_q cron_extensions -v extensions_file="${work}/extensions.sql" -f "${here}/cron_extensions_test.sql"
pass "extension bootstrap installs once and skips repeat DDL hooks"
psql_q cron_guard -f "${ops}/deploy/homepage-feed-warm.sql"
if [[ "$(psql_q cron_guard -At -c "select exists (select 1 from sciscape_private.visible_homepage_feed_snapshot)")" == t ]]; then
  pass "release warms the homepage feed before deploying the Worker"
else
  fail "release warmup left the homepage unavailable"
fi
psql_q cron_guard -v schedules_file="${work}/schedules.sql" -f "${here}/cron_test.sql"
pass "cron only invokes workers for due work or expired leases"

echo "== deploy guards"
fake="${work}/fake-repo"
mkdir -p "${fake}/supabase/functions/submit-publication" "${fake}/web"
cp -R "${ops}" "${fake}/ops"
echo '{}' >"${fake}/web/wrangler.jsonc"
echo 'export {}' >"${fake}/supabase/functions/submit-publication/index.ts"
git -C "${fake}" init -q
git -C "${fake}" add -A
git -C "${fake}" -c user.email=t@example.invalid -c user.name=test commit -q -m init
envfile="${work}/test.env"
cat >"${envfile}" <<'ENV'
SCISCAPE_ENVIRONMENT=test
SUPABASE_PROJECT_REF=abcdefghijklmnopqrst
SUPABASE_ACCESS_TOKEN=token-value
SUPABASE_DB_PASSWORD=db-password-value
CLOUDFLARE_API_TOKEN=cf-token
CLOUDFLARE_ACCOUNT_ID=cf-account
SCISCAPE_GATEWAY_SECRET=gateway-secret-value-0123456789abcdef
SCISCAPE_CRON_SECRET=cron-secret-value-0123456789abcdef
SUPABASE_ANON_KEY=anon-key-value-0123456789abcdef
DATABASE_URL=postgresql://postgres@127.0.0.1/none
ENV
out="$("${fake}/ops/deploy/deploy.sh" test all --dry-run --env-file "${envfile}" 2>&1)" && rc=0 || rc=$?
if [[ "${rc}" -eq 0 ]] && grep -q 'db push' <<<"${out}" && grep -q 'functions deploy submit-publication' <<<"${out}" && grep -q 'wrangler deploy --env test' <<<"${out}"; then
  pass "dry-run deploy plans migrations, functions, worker, cron"
else
  fail "dry-run deploy (rc=${rc})"; echo "${out}"
fi
if grep -q -E 'db-password-value|gateway-secret-value|cron-secret-value|anon-key-value' <<<"${out}"; then fail "secrets printed in dry-run"; else pass "secrets redacted"; fi
if "${fake}/ops/deploy/deploy.sh" production migrations --env-file "${envfile}" >/dev/null 2>&1; then
  fail "production without --yes allowed"
else
  pass "production requires --yes"
fi
if "${fake}/ops/deploy/deploy.sh" production migrations --yes --dry-run --env-file "${envfile}" >/dev/null 2>&1; then
  fail "environment file for test accepted for production"
else
  pass "environment file must match environment"
fi
cp "${envfile}" "${fake}/inside.env"
if "${fake}/ops/deploy/deploy.sh" test check --dry-run --env-file "${fake}/inside.env" >/dev/null 2>&1; then
  fail "dirty tree / in-repo secrets accepted"
else
  pass "untracked file (dirty tree) refused"
fi
git -C "${fake}" add inside.env
git -C "${fake}" -c user.email=t@example.invalid -c user.name=test commit -q -m secrets
if "${fake}/ops/deploy/deploy.sh" test check --dry-run --env-file "${fake}/inside.env" >/dev/null 2>&1; then
  fail "secrets file inside repository accepted"
else
  pass "secrets file inside repository refused"
fi

echo "== deployment automation"
python3 "${ops}/tests/deploy_test.py" || fail "deployment automation"
python3 "${ops}/tests/backup_test.py" || fail "backup retention"

echo "== shellcheck"
scripts=("${ops}"/lib/*.sh "${ops}"/deploy/*.sh "${ops}"/backup/*.sh "${ops}"/restore/*.sh "${ops}"/tests/*.sh "${dbtests}"/*.sh)
shellcheck_bin="${SHELLCHECK:-shellcheck}"
if command -v "${shellcheck_bin}" >/dev/null 2>&1; then
  if "${shellcheck_bin}" -x "${scripts[@]}"; then pass "shellcheck clean (${#scripts[@]} scripts)"; else fail "shellcheck"; fi
else
  echo "  skip  shellcheck not installed"
fi
for script in "${scripts[@]}"; do
  bash -n "${script}" || fail "bash -n ${script}"
done
pass "bash -n syntax check"

echo
if [[ "${failures}" -eq 0 ]]; then echo "ops tests: all passed"; else echo "ops tests: ${failures} failure(s)"; exit 1; fi
