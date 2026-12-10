#!/usr/bin/env python3
"""Verify an R2 backup archive and turn restored public cards into D1 SQL."""

import argparse
import json
from pathlib import Path
import re
import shutil
import sys
import tarfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backup"))
from publish import BUCKET, aws, completed_hourly, digest


def download(work):
    backups = completed_hourly()
    if not backups:
        raise SystemExit("No verified hourly backup exists")
    url = f"s3://{BUCKET}/{backups[-1]}"
    archive = work / "backup.tar"
    receipt = work / "backup.verified.json"
    print("Downloading the latest verified recovery archive", file=sys.stderr)
    aws("s3", "cp", url, str(archive), "--only-show-errors")
    aws("s3", "cp", url + ".verified.json", str(receipt), "--only-show-errors")
    if json.loads(receipt.read_text())["archive"] != backups[-1]:
        raise SystemExit("Backup receipt identifies a different archive")
    return archive, receipt


def extract(work, archive, receipt):
    verified = json.loads(receipt.read_text())
    if archive.stat().st_size != verified["archive_bytes"] or digest(archive) != verified["archive_sha256"]:
        raise SystemExit("Recovery archive does not match its verification receipt")
    with tarfile.open(archive, "r:") as bundle:
        members = bundle.getmembers()
        dumps = [member.name for member in members if member.name.endswith(".dump")]
        if len(dumps) != 1 or len(members) != 2 or not re.fullmatch(r"sciscape-[0-9TZ]+\.dump", dumps[0]):
            raise SystemExit("Unexpected files in recovery archive")
        dump = dumps[0]
        names = {dump, dump.removesuffix(".dump") + ".json"}
        if {member.name for member in members} != names or not all(member.isfile() for member in members):
            raise SystemExit("Unexpected files in recovery archive")
        for member in members:
            with bundle.extractfile(member) as source, (work / member.name).open("xb") as destination:
                shutil.copyfileobj(source, destination)
    return work / dump


# Read the projection once, as the Worker does. Search triggers build FTS and
# field/account memberships from these rows during import.
INSERT = """INSERT INTO search_documents
  (id,accepted_at,title,keywords,abstract,key_x,papers_only,categories,tags,domains,card,cited,rated,is_campaign,targets,subjects)
SELECT entry.value ->> '$.id', entry.value ->> '$.document.accepted_at',
       entry.value ->> '$.document.card.title',
       coalesce((SELECT group_concat(k.value, ' ') FROM json_each(entry.value -> '$.document.card.keywords') k), ''),
       entry.value ->> '$.document.card.abstract', entry.value ->> '$.document.key_x', entry.value ->> '$.document.papers_only',
       entry.value -> '$.document.card.categories', entry.value -> '$.document.tags',
       (SELECT json_group_array(a.value ->> '$.id') FROM json_each(entry.value -> '$.document.card.admission_accounts') a
         WHERE a.value ->> '$.type' = 'domain'),
       entry.value -> '$.document.card', entry.value ->> '$.document.cited', entry.value ->> '$.document.rated',
       entry.value ->> '$.document.is_campaign', entry.value -> '$.document.targets', entry.value -> '$.document.subjects'
FROM json_each("""
END = ") entry;\n"
MAX_STATEMENT_BYTES = 100_000


def quote(value):
    return "'" + value.replace("'", "''") + "'"


def write_large_card(sql, row):
    # SQL imports limit the statement length. Assemble longer values on D1.
    sql.write("CREATE TABLE search_seed_parts (ordinal INTEGER PRIMARY KEY, body TEXT NOT NULL);\n")
    payload = "[" + row + "]"
    for ordinal, offset in enumerate(range(0, len(payload), 20_000)):
        chunk = quote(payload[offset:offset + 20_000])
        sql.write(f"INSERT INTO search_seed_parts VALUES ({ordinal}, {chunk});\n")
    parts = "(SELECT group_concat(body, '') FROM (SELECT body FROM search_seed_parts ORDER BY ordinal))"
    sql.write(INSERT + parts + END)
    sql.write("DROP TABLE search_seed_parts;\n")


def make_seed(source, output, expected):
    ids = set()
    rows = []
    overhead = len((INSERT + quote("[]") + END).encode())
    total_bytes = overhead
    with source.open(encoding="utf-8") as documents, output.open("x", encoding="utf-8") as sql:
        for line in documents:
            change = json.loads(line)
            identifier = change["id"]
            if not re.fullmatch(r"[0-9a-f]{64}", identifier) or change["document"]["card"]["id"] != identifier:
                raise SystemExit("Invalid publication ID in the public search projection")
            if identifier in ids:
                raise SystemExit("Duplicate ID in the public search projection")
            ids.add(identifier)
            row = json.dumps(change, ensure_ascii=False, separators=(",", ":"))
            row_bytes = len(quote(row).encode()) - 2 + 1
            if total_bytes + row_bytes > MAX_STATEMENT_BYTES and rows:
                sql.write(INSERT + quote("[" + ",".join(rows) + "]") + END)
                rows = []
                total_bytes = overhead
            if overhead + row_bytes > MAX_STATEMENT_BYTES:
                write_large_card(sql, row)
            else:
                rows.append(row)
                total_bytes += row_bytes
        if rows:
            sql.write(INSERT + quote("[" + ",".join(rows) + "]") + END)
    if len(ids) != expected or not ids:
        raise SystemExit(f"Projection has {len(ids)} public cards, expected {expected}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    archive = commands.add_parser("extract")
    archive.add_argument("work", type=Path)
    archive.add_argument("--archive", type=Path)
    archive.add_argument("--receipt", type=Path)
    seed = commands.add_parser("sql")
    seed.add_argument("source", type=Path)
    seed.add_argument("output", type=Path)
    seed.add_argument("expected", type=int)
    args = parser.parse_args()
    if args.command == "extract":
        if bool(args.archive) != bool(args.receipt):
            parser.error("--archive and --receipt must be given together")
        archive, receipt = (args.archive, args.receipt) if args.archive else download(args.work)
        print(extract(args.work, archive, receipt))
    else:
        make_seed(args.source, args.output, args.expected)
