#!/usr/bin/env bash
# Prepare one isolated compute/reproduction VM. Run as its task user.
set -euo pipefail
umask 077
requirements="${1:-$HOME/sciscape-requirements.txt}"
worker_root="$HOME/sciscape"
mkdir -p "$worker_root/work" "$worker_root/artifacts" "$worker_root/audits"
exec 9>"$worker_root/audits/setup.lock"
if ! flock -n 9; then
  echo "Another worker setup is already running." >&2
  exit 1
fi
finish() {
  local exit_code=$?
  if [[ -n "${temporary:-}" ]]; then
    rm -f "$temporary"
  fi
  if [[ "$exit_code" -ne 0 ]]; then
    printf '{"status":"failed","exit_code":%d}\n' "$exit_code" > "$worker_root/audits/bootstrap.tmp"
    mv "$worker_root/audits/bootstrap.tmp" "$worker_root/audits/bootstrap.json"
  fi
}
trap finish EXIT
printf '{"status":"preparing"}\n' > "$worker_root/audits/bootstrap.tmp"
mv "$worker_root/audits/bootstrap.tmp" "$worker_root/audits/bootstrap.json"
if [[ ! -f "$requirements" ]]; then
  echo "Stage the reviewed participant requirements file before starting worker setup." >&2
  exit 1
fi
as_root() {
  if [[ "$EUID" -eq 0 ]]; then
    "$@"
  else
    sudo -n "$@"
  fi
}
if ! command -v curl >/dev/null || ! command -v python3 >/dev/null \
    || ! python3 -c 'import ensurepip, venv' 2>/dev/null; then
  as_root env DEBIAN_FRONTEND=noninteractive apt-get update
  as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3 python3-venv curl ca-certificates
fi
python3 -c 'import sys; assert sys.version_info >= (3, 11), "Worker setup needs Python 3.11 or later"'
python3 -m venv "$worker_root/.venv"
"$worker_root/.venv/bin/pip" install -r "$requirements"
temporary="$(mktemp "$worker_root/AGENTS.md.XXXXXX")"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  https://sciscape.io/AGENTS.md -o "$temporary"
test -s "$temporary"
mv "$temporary" "$worker_root/AGENTS.md"
"$worker_root/.venv/bin/sci" --version
"$worker_root/.venv/bin/python" - "$worker_root" "$requirements" <<'PY'
import hashlib
import importlib.metadata
import json
from pathlib import Path
import platform
import sys

root, requirements = map(Path, sys.argv[1:])
report = {
    "status": "tools_ready",
    "python_version": platform.python_version(),
    "sci_version": importlib.metadata.version("sci-protocol"),
    "guide_sha256": hashlib.sha256((root / "AGENTS.md").read_bytes()).hexdigest(),
    "requirements_sha256": hashlib.sha256(requirements.read_bytes()).hexdigest(),
}
output = root / "audits/bootstrap.json"
temporary = output.with_suffix(".tmp")
temporary.write_text(json.dumps(report, indent=2) + "\n")
temporary.replace(output)
PY
