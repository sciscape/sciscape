#!/usr/bin/env bash
# End-to-end smoke test: wrangler dev (local workerd) against PostgreSQL + PostgREST seeded
# by supabase/tests/database (same cluster helpers and REST seed), with a small proxy that
# maps /rest/v1 to PostgREST and stubs /functions/v1.
#
#   web/tests/e2e/run.sh [--keep]
#
# Requirements: PostgreSQL 17 binaries, postgrest, python3, curl, node, npm deps installed.
set -euo pipefail

web="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
db_dir="${web}/../supabase/tests/database"
# shellcheck source=../../../supabase/tests/database/lib.sh
source "${db_dir}/lib.sh"

keep=0
[[ "${1:-}" == "--keep" ]] && keep=1
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-e2e.XXXXXX")"
pids=()
cleanup() {
  for pid in "${pids[@]}"; do
    pkill -TERM -P "${pid}" 2>/dev/null || true
    kill "${pid}" 2>/dev/null || true
  done
  # wrangler dev starts workerd children of its own.
  if [[ -n "${worker_port:-}" ]]; then pkill -TERM -f "wrangler-dist/cli.js dev --port ${worker_port} " 2>/dev/null || true; fi
  wait 2>/dev/null || true
  cluster_stop
  if [[ "${keep}" -eq 0 ]]; then rm -rf "${work}"; else echo "kept ${work}"; fi
}
trap cleanup EXIT

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

wait_http() {
  local url="$1" i
  for i in $(seq 1 150); do
    if curl -s -o /dev/null "${url}"; then return 0; fi
    sleep 0.2
  done
  return 1
}

echo "== database"
cluster_start "${work}/cluster"
prepare_database e2e
apply_migrations e2e
psql_q e2e -f "${db_dir}/helpers.sql" >/dev/null
psql_q e2e -f "${db_dir}/rest_seed.sql" >/dev/null
seed() { psql_q e2e -At -c "select value from t.seed where name = '$1'"; }
target="$(seed target)"; lookup="$(seed lookup)"; blocked="$(seed blocked)"; other_x="$(seed other_key_x)"
neural="$(seed neural)"
pass "seeded (target ${target:0:12}…)"

rest_port="$(free_port)"; proxy_port="$(free_port)"; worker_port="$(free_port)"
cat >"${work}/postgrest.conf" <<CONF
db-uri = "postgres://authenticator:authenticator@127.0.0.1:${PGPORT}/e2e"
db-schemas = "sciscape_catalog_v1, sciscape_worker_v1"
db-anon-role = "anon"
db-extra-search-path = "public"
db-max-rows = 1000
server-host = "127.0.0.1"
server-port = ${rest_port}
jwt-secret = "e2e-only-secret-at-least-thirty-two-characters"
CONF
postgrest "${work}/postgrest.conf" >"${work}/postgrest.log" 2>&1 & pids+=($!)
node "${web}/tests/e2e/proxy.mjs" "${proxy_port}" "${rest_port}" & pids+=($!)
wait_http "http://127.0.0.1:${rest_port}/" || { fail "postgrest did not start"; exit 1; }

echo "== wrangler dev"
(cd "${web}" && node scripts/build.mjs --client-only >/dev/null)
origin="http://localhost:${worker_port}"
(cd "${web}" && WRANGLER_SEND_METRICS=false exec ./node_modules/.bin/wrangler dev --port "${worker_port}" --ip 127.0.0.1 \
  --var "SUPABASE_URL:http://127.0.0.1:${proxy_port}" --var "PUBLIC_ORIGIN:${origin}" \
  --var "SCISCAPE_ENVIRONMENT:test" \
  --var "SUPABASE_ANON_KEY:e2e-anon" --var "SCISCAPE_GATEWAY_SECRET:e2e-secret" \
  >"${work}/wrangler.log" 2>&1) & pids+=($!)
if ! wait_http "http://127.0.0.1:${worker_port}/robots.txt"; then
  fail "wrangler dev did not start"; tail -30 "${work}/wrangler.log"; exit 1
fi
pass "worker on ${origin}"

base="http://127.0.0.1:${worker_port}"
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
header() { curl -s -D - -o /dev/null "${@:2}" | tr -d '\r' | awk -v h="$(echo "$1" | tr 'A-Z' 'a-z')" -F': ' 'tolower($1)==h {print $2}'; }
check() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1: got '$2', want '$3'"; fi; }
contains() { if grep -q -- "$3" <<<"$2"; then pass "$1"; else fail "$1: missing '$3'"; fi; }

echo "== routes"
check "descriptor 200" "$(status "${base}/.well-known/sci/index.json")" 200
contains "descriptor origin" "$(curl -s "${base}/.well-known/sci/index.json")" "${origin}/api/publications/{id}/sources"
home="$(curl -s "${base}/")"
contains "homepage snapshot lists a research paper" "${home}" "Spike sorting"
if grep -q "data-id=\"${target}\"" <<<"${home}"; then fail "homepage lists a campaign charter"; else pass "homepage lists research papers only"; fi
contains "home totals" "${home}" "3 Publications"
if grep -q "Blocked neural decoding paper" <<<"${home}"; then fail "home hides blocked"; else pass "home hides blocked"; fi
check "home redirects old domain links" "$(header Location "${base}/?domain=other.example")" "/?account=domain%3Aother.example"
check "home account filter for domains" "$(curl -s "${base}/?account=domain%3Aother.example" | grep -c 'class="pub"' || true)" 1
check "home accepts qualified handles from the search form" "$(header Location "${base}/?q=github%3A%40octolab")" "/?account=github%3Aoctolab"
check "home q search" "$(curl -s "${base}/?q=chemistry" | grep -c 'class="pub"' || true)" 1
check "/p catalog 200" "$(status "${base}/p/${target}")" 200
contains "/p catalog cited-by" "$(curl -s "${base}/p/${target}")" "Spike sorting"
contains "directory lists admitted campaign" "$(curl -s "${base}/campaigns")" "Neural decoding of spikes"
campaign_page="$(curl -s "${base}/p/${target}")"
contains "campaign stays at the publication URL" "${campaign_page}" "Papers in this campaign"
contains "campaign exposes full signed citation target" "${campaign_page}" "^sci:sha256:${target}$"
check "/p lookup-only 302" "$(status "${base}/p/${lookup}")" 302
check "/p lookup-only location" "$(header Location "${base}/p/${lookup}")" "/reader?sha=${lookup}"
check "/p blocked 410" "$(status "${base}/p/${blocked}")" 410
check "/p unknown 404" "$(status "${base}/p/$(printf '1%.0s' {1..64})")" 404
check "/p prefix 302" "$(status "${base}/p/${target:0:16}")" 302
check "/p prefix no-store" "$(header Cache-Control "${base}/p/${target:0:16}")" "no-store"
check "/p blocked prefix 404" "$(status "${base}/p/${blocked:0:16}")" 404
check "/reader blocked 410" "$(status "${base}/reader?sha=${blocked}")" 410
check "/reader lookup 200" "$(status "${base}/reader?sha=${lookup}")" 200
check "/reader bad 400" "$(status "${base}/reader?x=1")" 400
check "sources lookup-only" "$(curl -s "${base}/api/publications/${lookup}/sources")" '{"descriptors":["https://lookup.example/.well-known/sci/archive.json"]}'
check "sources blocked empty" "$(curl -s "${base}/api/publications/${blocked}/sources")" '{"descriptors":[]}'
check "revocation 200" "$(status "${base}/api/keys/${other_x}/revocation/revocation.json")" 200
check "timestamps 404" "$(status "${base}/api/publications/${target}/timestamps")" 404
check "catalog proxy" "$(curl -s "${base}/api/catalog/totals?select=publications")" '[{"publications":3}]'
check "catalog POST 405" "$(status -X POST -d '{}' "${base}/api/catalog/publications")" 405
check "catalog private profile ignored" "$(curl -s -H 'Accept-Profile: sciscape_private' "${base}/api/catalog/totals?select=publications")" '[{"publications":3}]'
check "CORS on catalog" "$(header Access-Control-Allow-Origin "${base}/api/catalog/totals")" "*"
check "sitemap index" "$(curl -s "${base}/sitemap.xml" | grep -c 'publications-0.xml')" 1
check "sitemap shard urls" "$(curl -s "${base}/sitemaps/publications-0.xml" | grep -o '<url>' | wc -l | tr -d ' ')" 3
submit="$(curl -s -X POST -H 'Content-Type: application/json' -H 'X-Forwarded-For: 10.9.9.9' -d '{}' "${base}/api/submit/report")"
contains "submit forwards secret" "${submit}" '"gateway_secret":"e2e-secret"'
contains "submit drops X-Forwarded-For" "${submit}" '"forwarded_for":null'
contains "submit client IP from CF-Connecting-IP" "${submit}" '"client_ip":"'
if grep -q '"client_ip":"10.9.9.9"' <<<"${submit}"; then fail "spoofed client IP used"; else pass "spoofed client IP ignored"; fi

echo "== homepage snapshot visibility"
psql_q e2e -c "select sciscape_private.block('publication', '${neural}', 'End-to-end homepage withdrawal', 'test')" >/dev/null
check "homepage stays navigable while the snapshot is withdrawn" "$(status "${base}/")" 200
withdrawn="$(curl -s "${base}/")"
contains "homepage explains the withdrawn feed" "${withdrawn}" "Latest publications are temporarily unavailable"
if grep -q "data-id=\"${neural}\"" <<<"${withdrawn}"; then fail "withdrawn homepage exposes the blocked paper"; else pass "homepage withdraws the previous snapshot immediately"; fi
psql_q e2e -c "select sciscape_private.refresh_homepage_feed()" >/dev/null
check "homepage serves the refreshed snapshot" "$(status "${base}/")" 200
home="$(curl -s "${base}/")"
if grep -q "data-id=\"${neural}\"" <<<"${home}"; then fail "refreshed homepage lists the blocked paper"; else pass "refreshed homepage hides the blocked paper"; fi

echo
if [[ "${failures}" -eq 0 ]]; then echo "e2e: all passed"; else echo "e2e: ${failures} failure(s)"; tail -20 "${work}/wrangler.log"; exit 1; fi
