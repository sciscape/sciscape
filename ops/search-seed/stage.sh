#!/usr/bin/env bash
# Restore a verified archive offline and bulk-seed an isolated D1 database.
# Usage: bash ops/search-seed/stage.sh --remote [--complete-live]
#        bash ops/search-seed/stage.sh --local --archive FILE --receipt FILE
set -euo pipefail
umask 077
case "${1:-}" in
  --remote|--local) mode="$1"; shift ;;
  *) printf '%s\n' 'Specify --remote or --local' >&2; exit 2 ;;
esac
complete_live=0
if [[ "${mode}" == --remote && "${1:-}" == --complete-live ]]; then
  complete_live=1
  shift
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "${here}/../.." && pwd)"
# shellcheck source=SCRIPTDIR/../../supabase/tests/database/lib.sh
source "${root}/supabase/tests/database/lib.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-seed.XXXXXX")"
cleanup() { cluster_stop; rm -rf "${work}"; }
trap cleanup EXIT
mkdir "${work}/source"

dump="$(python3 -B "${here}/prepare.py" extract "${work}/source" "$@")"
cluster_start "${work}/source/cluster"
prepare_database search_seed
apply_migrations search_seed >"${work}/source/migrations.log"
if ! "${root}/ops/restore/restore.sh" --db-url "postgresql://postgres@${PGHOST}:${PGPORT}/search_seed" \
    --dump "${dump}" >"${work}/source/restore.log" 2>&1; then
  printf '%s\n' 'The verified backup could not be restored. Check that the backup uses the current migrations.' >&2
  exit 1
fi
count="$(psql_q search_seed -At -c 'select count(*) from sciscape_private.visible_catalog')"
backup_started="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["started_at"])' "${dump%.dump}.json")"
backup_policy="$(psql_q search_seed -At -c 'select sciscape_private.search_index_policy_version()')"
psql_q search_seed -At -f "${here}/public-cards.sql" >"${work}/public-cards.ndjson"
python3 -B "${here}/prepare.py" sql "${work}/public-cards.ndjson" "${work}/search-seed.sql" "${count}"
cluster_stop
rm -rf "${work}/source"
printf 'Built a D1 SQL seed with %s public cards\n' "${count}"

cd "${root}/web"
export WRANGLER_SEND_METRICS=false
python3 - "${mode}" "${work}/wrangler.json" >"${work}/d1-target" <<'PY'
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

mode, config = sys.argv[1:]
name = f"sciscape-search-seed-{uuid4().hex[:12]}"
identifier = str(uuid4())
if mode == "--remote":
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    if not re.fullmatch(r"[0-9a-f]{32}", account):
        raise SystemExit("Invalid Cloudflare account identifier")
    request = Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/d1/database",
        headers={"Content-Type": "application/json"},
        data=json.dumps({"name": name, "read_replication": {"mode": "auto"}}).encode(),
        method="POST",
    )
    request.add_unredirected_header("Authorization", f"Bearer {os.environ['CLOUDFLARE_API_TOKEN']}")
    try:
        with urlopen(request, timeout=30) as response:
            result = json.load(response)
        identifier = result["result"]["uuid"]
    except HTTPError as error:
        raise SystemExit(f"Creating the isolated D1 database returned HTTP {error.code}") from None
    print(f"Created isolated D1 database {name} ({identifier})", file=sys.stderr)
Path(config).write_text(json.dumps({
    "name": name,
    "d1_databases": [{"binding": "SEARCH_INDEX", "database_name": name, "database_id": identifier,
                      "migrations_dir": str(Path('d1/search').resolve())}],
}))
print(name, identifier)
PY
read -r name id <"${work}/d1-target"
flags=("${mode}" --config "${work}/wrangler.json")
if [[ "${mode}" == --local ]]; then flags+=(--persist-to "${work}/d1"); fi
npx --no-install wrangler d1 migrations apply SEARCH_INDEX "${flags[@]}"
npx --no-install wrangler d1 execute SEARCH_INDEX "${flags[@]}" --file "${work}/search-seed.sql" --yes >"${work}/import.log" || {
  tail -15 "${work}/import.log" >&2; exit 1;
}
npx --no-install wrangler d1 execute SEARCH_INDEX "${flags[@]}" \
  --command "INSERT INTO search_terms(search_terms, rank) VALUES ('integrity-check', 1)" --json >/dev/null
npx --no-install wrangler d1 execute SEARCH_INDEX "${flags[@]}" --json \
  --command 'SELECT count(card) AS cards, (SELECT projection_ready FROM search_edge_state) AS ready FROM search_documents' \
  >"${work}/verify.json"
python3 - "${work}/verify.json" "${count}" <<'PY'
import json
from pathlib import Path
import sys

results = json.loads(Path(sys.argv[1]).read_text())
verification = results[0]["results"][0]
if verification != {"cards": int(sys.argv[2]), "ready": 0}:
    raise SystemExit(f"Unexpected D1 verification result: {verification}")
PY
printf 'Verified %s cards and FTS integrity in %s (%s). Promotion still requires current moderation and catalog reconciliation.\n' \
  "${count}" "${name}" "${id}"
if [[ "${mode}" == --remote && -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf 'Staged **%s** public cards in D1 `%s` (`%s`). FTS integrity passed.\n' \
    "${count}" "${name}" "${id}" >>"${GITHUB_STEP_SUMMARY}"
fi
if (( complete_live )); then
  python3 -B "${here}/live.py" "${work}/public-cards.ndjson" "${root}/web/d1/search/bindings.json" "${backup_started}" "${backup_policy}"
fi
