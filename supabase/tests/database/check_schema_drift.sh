#!/usr/bin/env bash
# Check that supabase/migrations and supabase/schemas build the same database.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib.sh
source "${here}/lib.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/sciscape-drift.XXXXXX")"
trap 'cluster_stop; rm -rf "${work}"' EXIT
cluster_start "${work}/cluster"
schema_drift_check "${work}"
echo "schema drift check: OK (migrations == schemas)"
