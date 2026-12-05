#!/usr/bin/env python3
"""Complete an existing D1 warmup with verified public cards from a staged seed."""

from datetime import datetime, timedelta, timezone
from http.client import HTTPException, HTTPSConnection
import json
import os
from pathlib import Path
import re
import sys
import time

from prepare import INSERT


FILL = INSERT + """?) entry
WHERE (SELECT projection_ready FROM search_edge_state WHERE singleton = 1) = 0
  AND EXISTS (SELECT 1 FROM search_documents WHERE id = (entry.value ->> '$.id') AND card IS NULL)
ON CONFLICT(id) DO UPDATE SET
  keywords = excluded.keywords, domains = excluded.domains, card = excluded.card, cited = excluded.cited, rated = excluded.rated,
  is_campaign = excluded.is_campaign, targets = excluded.targets, subjects = excluded.subjects
WHERE search_documents.card IS NULL
  AND search_documents.accepted_at = excluded.accepted_at AND search_documents.key_x = excluded.key_x
  AND search_documents.title = excluded.title AND search_documents.abstract = excluded.abstract
  AND json(search_documents.categories) = json(excluded.categories)
  AND json(search_documents.tags) = json(excluded.tags)"""
STATE = """SELECT projection_ready, (SELECT count(*) FROM search_documents WHERE card IS NULL) AS missing
FROM search_edge_state WHERE singleton = 1"""
PROMOTE = """UPDATE search_edge_state SET projection_ready = 1
WHERE singleton = 1 AND projection_ready = 0 AND projection_started = 1 AND graph_refreshed_at > 0
  AND policy_observed_at > unixepoch('subsec') * 1000 - 295000
  AND policy_observed_at <= unixepoch('subsec') * 1000 + 5000
  AND EXISTS (SELECT 1 FROM search_sync WHERE singleton = 1 AND ready = 1 AND policy_version = ?
              AND last_synced_at > unixepoch('subsec') * 1000 - 300000
              AND lease_until <= unixepoch('subsec') * 1000)
  AND EXISTS (SELECT 1 FROM search_documents)
  AND NOT EXISTS (SELECT 1 FROM search_documents WHERE card IS NULL)"""
MAX_PAYLOAD = 192 * 1024
MAX_ROWS = 75


def pages(path):
    rows = []
    size = 2
    with path.open(encoding="utf-8") as documents:
        for line in documents:
            row = line.strip()
            if not row:
                continue
            length = len(row.encode("utf-8")) + 1
            if length + 2 > MAX_PAYLOAD:
                raise SystemExit("A public card exceeds the live index sync limit")
            if size + length > MAX_PAYLOAD or len(rows) == MAX_ROWS:
                yield "[" + ",".join(rows) + "]"
                rows = []
                size = 2
            rows.append(row)
            size += length
    if rows:
        yield "[" + ",".join(rows) + "]"


def query(connection, endpoint, headers, sql, *params):
    payload = json.dumps({"sql": sql, "params": params})
    for attempt in range(4):
        try:
            connection.request("POST", endpoint, payload, headers)
            response = connection.getresponse()
            body = response.read()
        except (HTTPException, OSError):
            problem = "Cloudflare D1 connection interrupted"
        else:
            if response.status == 200:
                result = json.loads(body)
                statements = result.get("result") or []
                if not result.get("success") or not statements or not statements[0].get("success"):
                    raise SystemExit("Cloudflare reported an unsuccessful live D1 query")
                return statements[0].get("results", [])
            problem = f"Cloudflare D1 query returned HTTP {response.status}"
            if response.status != 429 and response.status < 500:
                raise SystemExit(problem)
        connection.close()
        if attempt == 3:
            raise SystemExit(problem)
        # Replaying any of these statements preserves newer cards and the cutover gate.
        time.sleep(2 ** attempt)


def complete(cards_path, bindings_path, archive_started, policy_version):
    age = datetime.now(timezone.utc) - datetime.fromisoformat(archive_started.replace("Z", "+00:00"))
    if age > timedelta(hours=2) or age < -timedelta(seconds=5):
        print("The archive falls outside the two-hour reconciliation window. The normal sync will continue.")
        return
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    database = json.loads(bindings_path.read_text())["production"]
    if not re.fullmatch(r"[0-9a-f]{32}", account) or not re.fullmatch(r"[0-9a-f-]{36}", database):
        raise SystemExit("Invalid production D1 binding")
    endpoint = f"/client/v4/accounts/{account}/d1/database/{database}/query"
    headers = {"Authorization": f"Bearer {os.environ['CLOUDFLARE_API_TOKEN']}", "Content-Type": "application/json"}
    connection = HTTPSConnection("api.cloudflare.com", timeout=30)
    try:
        state = query(connection, endpoint, headers, STATE)[0]
        if state["projection_ready"]:
            print("Production search has already switched to D1")
            return
        if state["missing"]:
            for page in pages(cards_path):
                query(connection, endpoint, headers, FILL, page)
        for attempt in range(12):
            query(connection, endpoint, headers, PROMOTE, policy_version)
            state = query(connection, endpoint, headers, STATE)[0]
            if state["projection_ready"]:
                print("Production D1 coverage and moderation checks passed. Search can use the completed projection.")
                return
            if state["missing"]:
                print(f"Production D1 has {state['missing']} rows still missing a card. The normal sync will continue.")
                return
            if attempt < 11:
                connection.close()
                time.sleep(10)
        print("Every production D1 row has a card. The normal sync will check readiness again.")
    finally:
        connection.close()


if __name__ == "__main__":
    complete(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4])
