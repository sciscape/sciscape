"""Import a published Landscape issue into the site, verified, without executing it.

Usage: python3 ops/landscape/import.py <publication ID> <slug> [--archive URL ...] [--in https://sciscape.io]

Downloads the exact publication with `sci pull` (complete bundle verification), verifies it again, checks that
files/issue.ts only imports types from the Landscape interface, and copies:
  manifest.json, manifest.json.sig, sci.json, README.md, LICENSE, files/*.ts  ->  web/src/landscape/issues/<slug>/
  every other files/* asset                                                 ->  web/public/landscape/<slug>/files/
Then add or update the registry entry in web/src/landscape/registry.ts and review the imported code in a PR.
The web tests re-check the manifest digest, signature and every copied file offline. Never edit the copies.
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE_ROOT_FILES = ["manifest.json", "manifest.json.sig", "sci.json", "README.md", "LICENSE"]
ALLOWED_IMPORT = re.compile(r"^import type \{[^}]*\} from '\.\./\.\./\.\./interface\.ts';$")

parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
parser.add_argument("id", help="publication ID: <64 hex>, sha256:<hex> or sci:sha256:<hex>")
parser.add_argument("slug", help="issue slug, e.g. 2026-12")
parser.add_argument("--archive", action="append", default=[], help="archive repository or descriptor URL (repeatable)")
parser.add_argument("--in", dest="index", default="https://sciscape.io", help="index used to find sources")
parser.add_argument("--sci", default="sci", help="path to the sci CLI")
args = parser.parse_args()

digest = args.id.removeprefix("sci:").removeprefix("sha256:")
if not re.fullmatch(r"[0-9a-f]{64}", digest) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}", args.slug):
    sys.exit("expected a 64-hex publication ID and a YYYY-MM slug")

with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp) / digest
    pull = [args.sci, "pull", f"sha256:{digest}", "--output", str(out)]
    pull += [part for archive in args.archive for part in ("--archive", archive)] or ["--in", args.index]
    subprocess.run(pull, check=True)
    report = json.loads(subprocess.run([args.sci, "verify", str(out), "--json"], check=True, capture_output=True, text=True).stdout)
    if report.get("status") != "ok" or report["result"]["checks"]["bundle"]["status"] != "valid":
        sys.exit(f"verification failed: {json.dumps(report)[:500]}")

    issue = out / "files" / "issue.ts"
    if not issue.is_file():
        sys.exit("the publication has no files/issue.ts")
    imports = [line for line in issue.read_text("utf-8").splitlines() if re.match(r"\s*(import|export .* from)\b", line)]
    bad = [line for line in imports if not ALLOWED_IMPORT.match(line.strip())]
    if bad or re.search(r"\bimport\s*\(|\brequire\s*\(", issue.read_text("utf-8")):
        sys.exit(f"files/issue.ts may only `import type {{...}} from '../../../interface.ts'`; found: {bad[:3]}")

    source = ROOT / "web/src/landscape/issues" / args.slug
    public = ROOT / "web/public/landscape" / args.slug
    for folder in (source, public):
        if folder.exists():
            shutil.rmtree(folder)
    (source / "files").mkdir(parents=True)
    (public / "files").mkdir(parents=True)
    for name in SOURCE_ROOT_FILES:
        shutil.copy2(out / name, source / name)
    manifest = json.loads((out / "manifest.json").read_text("utf-8"))
    for path in manifest["files"]:
        if not path.startswith("files/"):
            continue
        target = (source if path.endswith(".ts") else public) / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(out / path, target)

print(f"imported sha256:{digest} into web/src/landscape/issues/{args.slug}/ and web/public/landscape/{args.slug}/")
print(f"registry entry: {{ slug: '{args.slug}', publicationId: '{digest}', authorName: '<reviewed credit>', module: <import ./issues/{args.slug}/files/issue.ts> }}")
