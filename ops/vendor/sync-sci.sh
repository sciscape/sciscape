#!/usr/bin/env bash
# Build the SCI TypeScript library at a pinned sci-dev commit and vendor it
# into the Worker and the Edge Functions.
#
# Usage: ops/vendor/sync-sci.sh [--check] [--source DIR] [COMMIT]
#   COMMIT    sci-dev commit to build (default: the commit in SOURCE.json)
#   --source  build from a local sci-dev checkout instead of cloning
#   --check   rebuild and fail if the vendored files differ
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../.." && pwd)
targets=("$repo_root/web/src/vendor/sci" "$repo_root/supabase/functions/_shared/sci")
pin_file="$repo_root/web/src/vendor/sci/SOURCE.json"
repository=${SCI_REPOSITORY:-https://github.com/azaho/sci-dev.git}

check=0 source_dir="" commit=""
while (($#)); do
  case $1 in
    --check) check=1 ;;
    --source) source_dir=$2; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) commit=$1 ;;
  esac
  shift
done

if [[ -z $commit && -f $pin_file ]]; then
  commit=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$pin_file")
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [[ -n $source_dir ]]; then
  src=$(cd "$source_dir" && pwd)
  if [[ -z $commit ]]; then commit=$(git -C "$src" rev-parse HEAD); fi
else
  [[ -n $commit ]] || { echo "error: no commit given and no SOURCE.json pin" >&2; exit 2; }
  git clone --quiet "$repository" "$work/sci"
  git -C "$work/sci" checkout --quiet "$commit"
  src=$work/sci
fi

(cd "$src/typescript" && npm ci --silent && npm run --silent build)

out=$work/out
mkdir -p "$out"
cp "$src/typescript/dist/sci.bundle.js" "$out/"
find "$src/typescript/dist" -maxdepth 1 -name '*.d.ts' -exec cp {} "$out/" \;
cp "$src/LICENSE" "$out/LICENSE"
bundle_sha=$(shasum -a 256 "$out/sci.bundle.js" | cut -d' ' -f1)
cat > "$out/SOURCE.json" <<JSON
{
  "repository": "https://github.com/azaho/sci-dev",
  "path": "typescript",
  "commit": "$commit",
  "bundle_sha256": "$bundle_sha"
}
JSON

status=0
for target in "${targets[@]}"; do
  if ((check)); then
    if ! diff -r "$out" "$target" >/dev/null; then
      echo "vendored SCI library differs from $commit: $target" >&2
      status=1
    fi
  else
    rm -rf "$target"
    mkdir -p "$target"
    cp -R "$out/." "$target/"
    echo "vendored @sci/core $commit -> ${target#"$repo_root"/}"
  fi
done
# The public protocol page must describe the same revision as the library.
protocol="$repo_root/web/src/vendor/protocol/README.md"
git -C "$src" show "$commit:protocol/README.md" > "$work/protocol.md"
if ((check)); then
  if ! cmp -s "$work/protocol.md" "$protocol"; then
    echo "vendored SCI protocol differs from $commit: $protocol" >&2
    status=1
  fi
else
  mkdir -p "$(dirname "$protocol")"
  cp "$work/protocol.md" "$protocol"
fi
exit $status
