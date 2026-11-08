#!/usr/bin/env bash
# Edge Function tests: unit tests plus integration tests against a throwaway
# PostgreSQL 17 cluster migrated with supabase/migrations (the database test
# harness in supabase/tests/database/lib.sh).
#
#   supabase/tests/functions/run.sh [--unit] [deno test args...]
#
# --unit skips the database; integration tests then report as ignored.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
functions_dir="$(cd "${here}/../../functions" && pwd)"

unit_only=0
if [[ "${1:-}" == "--unit" ]]; then unit_only=1; shift; fi

deno_test() {
  (cd "${functions_dir}" && deno test --config "${functions_dir}/deno.json" \
    --allow-env --allow-read --allow-net --allow-sys "$@" "${here}")
}

if [[ "${unit_only}" -eq 1 ]]; then
  deno_test "$@"
  exit
fi

# shellcheck source=../database/lib.sh
source "${here}/../database/lib.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-fntest.XXXXXX")"
cleanup() { cluster_stop; rm -rf "${work}"; }
trap cleanup EXIT

cluster_start "${work}/cluster" >/dev/null
prepare_database template_migrated
apply_migrations template_migrated >/dev/null
export SCISCAPE_TEST_PG_ADMIN_URL="postgres://postgres@127.0.0.1:${PGPORT}/postgres"
export SCISCAPE_TEST_PG_TEMPLATE="template_migrated"
deno_test "$@"
