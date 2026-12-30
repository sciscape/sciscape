"""PostgREST contract test for the public catalog and Worker lookup API.

Usage: python3 -I rest_test.py <base_url> <seed.json>
Standard library only. Exits non-zero on the first failed group.
"""

from __future__ import annotations

import base64
import hashlib
from datetime import datetime, timezone
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

BASE = sys.argv[1].rstrip("/")
SEED: dict[str, str] = json.load(open(sys.argv[2], encoding="utf-8"))
CATALOG = "sciscape_catalog_v1"
WORKER = "sciscape_worker_v1"
FAILURES: list[str] = []
PASSED = 0


def request(method: str, path: str, *, profile: str | None = CATALOG, body: Any = None,
            headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], Any]:
    hdrs = dict(headers or {})
    if profile is not None:
        hdrs["Accept-Profile" if method in ("GET", "HEAD") else "Content-Profile"] = profile
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read()
            status, rh = resp.status, {k.lower(): v for k, v in resp.headers.items()}
    except urllib.error.HTTPError as err:
        raw = err.read()
        status, rh = err.code, {k.lower(): v for k, v in err.headers.items()}
    parsed: Any = None
    if raw:
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = raw.decode(errors="replace")
    return status, rh, parsed


def q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


def check(name: str, condition: bool, detail: Any = "") -> None:
    global PASSED
    if condition:
        PASSED += 1
    else:
        FAILURES.append(f"{name}: {detail}")


def get(path: str, profile: str = CATALOG) -> Any:
    status, _, body = request("GET", path, profile=profile)
    if status != 200:
        raise AssertionError(f"GET {path} -> {status} {body}")
    return body


target, neural, other, blocked, lookup = (SEED[k] for k in ("target", "neural", "other", "blocked", "lookup"))

fields = get("/rpc/campaign_fields", WORKER)
check("field discovery includes cached paper totals",
      len(fields) > 0 and all(isinstance(r["paper_count"], int) for r in fields))
check("field scope lookup", get("/rpc/campaign_scope?p_scope=neuroscience", WORKER) ==
      {"label": "Neuroscience", "canonical_id": None})
check("field activity with and without a limit",
      get("/rpc/campaign_field_activity?p_limit=5", WORKER)["hours"] ==
      get("/rpc/campaign_field_activity", WORKER)["hours"] == 24)

home = get("/rpc/cache_versions?p_homepage=true", WORKER)
home_rows = get(f"/rpc/homepage_feed?{urllib.parse.urlencode({'p_updated_at': home['homepage_feed_snapshot_at']})}", WORKER)
check("default homepage reads the visible snapshot",
      home["homepage_feed_snapshot_available"] and {r["id"] for r in home_rows} == {neural, other},
      "the homepage shows research papers and excludes the campaign charter")

# --- Reads -----------------------------------------------------------------
rows = get("/publications?select=id&order=accepted_at.desc,id.desc")
ids = [r["id"] for r in rows]
check("catalog lists admitted entries", set(ids) == {target, neural, other}, ids)
check("blocked excluded", blocked not in ids, ids)
check("lookup-only excluded", lookup not in ids, ids)

status, _, body = request("GET", "/catalog_entries?select=id&limit=1")
check("internal catalog barrier is not readable", status in (401, 403), (status, body))

status, headers, body = request("HEAD", "/publications")
check("HEAD allowed", status == 200 and not body, (status, body))

body = get(f"/publications?id=eq.{target}&select=id,title,abstract,public_key")
check("select by id", len(body) == 1 and set(body[0]) == {"id", "title", "abstract", "public_key"}, body)
check("public_key JWK", body[0]["public_key"] == {"kty": "OKP", "crv": "Ed25519", "x": SEED["target_key_x"]}, body)
check("unmatched id returns []", get(f"/publications?id=eq.{'0' * 64}") == [], "")
check("blocked id returns []", get(f"/publications?id=eq.{blocked}") == [], "")

body = get("/publications?search_text=plfts(simple)." + q("neural decoding") + "&order=accepted_at.desc,id.desc&limit=20&select=id")
check("plfts(simple) search", {r["id"] for r in body} == {target, neural}, body)

accounts = q('[{"type":"domain","id":"lab.example"}]')
body = get(f"/publications?admission_accounts=cs.{accounts}&order=accepted_at.desc,id.desc&limit=20&select=id,admission_accounts")
check("admission_accounts cs.", {r["id"] for r in body} == {target, other}, body)

cats = q('[{"scheme":"arxiv","code":"cs.LG"}]')
body = get(f"/publications?categories=cs.{cats}&limit=20&select=id")
check("categories cs. exact pair", [r["id"] for r in body] == [target], body)

body = get(f"/publications?public_key->>x=eq.{SEED['target_key_x']}&select=id")
check("key filter on public_key.x", [r["id"] for r in body] == [target], body)

body = get(f"/publications?id=eq.{other}&select=revoked,current_accounts")
check("revoked flag", body[0]["revoked"] is True and body[0]["current_accounts"] == [], body)

body = get(f"/publications?id=like.{target[:6]}*&select=id")
check("prefix filter via like", target in [r["id"] for r in body], body)

# Keyset pagination: (accepted_at desc, id desc).
page1 = get("/publications?select=id,accepted_at&order=accepted_at.desc,id.desc&limit=2")
last = page1[-1]
cont = q(f"(accepted_at.lt.{last['accepted_at']},and(accepted_at.eq.{last['accepted_at']},id.lt.{last['id']}))")
page2 = get(f"/publications?select=id,accepted_at&or={cont}&order=accepted_at.desc,id.desc&limit=2")
check("keyset continuation", [r["id"] for r in page1 + page2] == ids and len(page2) == 1, (page1, page2, ids))

body = get("/publications?select=id,citing_publications&order=citing_publications.desc,accepted_at.desc,id.desc&limit=1")
check("citation sort", body[0]["id"] == target and body[0]["citing_publications"] == 2, body)

body = get(f"/publications?id=eq.{target}&select=citing_publications,citing_publications_24h,citing_publications_48h,citing_publications_7d,descriptors,source_status")
check("citation windows present", body[0]["citing_publications"] == 2, body)
check("descriptors", body[0]["descriptors"] == ["https://archive.example/.well-known/sci/archive.json"], body)

# Every computed citation column can be selected, combined, filtered and
# ordered under a category filter and on unfiltered pages (regression: these
# timed out as PGRST000 when computed per citation for every catalog entry).
campaigns = "categories=cs." + q('[{"scheme":"sciscape","code":"campaign"}]')
COMPUTED = ["has_campaign_parent", "citing_publications", "citing_publications_24h", "citing_publications_48h",
            "citing_publications_7d", "citing_papers", "campaign_activity_at", "vote_score", "revoked"]
campaign_activity = datetime(2026, 11, 2, tzinfo=timezone.utc)
expected = {"has_campaign_parent": False, "citing_publications": 2, "citing_publications_24h": 0,
            "citing_publications_48h": 0, "citing_publications_7d": 0, "citing_papers": 2,
            "campaign_activity_at": campaign_activity, "vote_score": 0, "revoked": False}
for column in COMPUTED:
    body = get(f"/publications?{campaigns}&select=id,{column}&limit=3")
    values = [
        {**row, column: datetime.fromisoformat(row[column])} if column == "campaign_activity_at" else row
        for row in body
    ]
    check(f"campaign filter selects {column}", values == [{"id": target, column: expected[column]}], body)
    body = get(f"/publications?select=id&order={column}.desc.nullslast,id.desc&limit=20")
    check(f"unfiltered page orders by {column}", len(body) == 3, body)
body = get(f"/publications?{campaigns}&select=id,title,abstract,accepted_at,{','.join(COMPUTED)}&limit=3")
computed = {k: body[0][k] for k in COMPUTED} if len(body) == 1 else {}
if computed:
    computed["campaign_activity_at"] = datetime.fromisoformat(computed["campaign_activity_at"])
check("campaign filter selects all computed columns together", computed == expected, body)
body = get(f"/publications?{campaigns}&select=id&order=campaign_activity_at.desc.nullslast&limit=3")
check("campaign filter orders by campaign_activity_at", body == [{"id": target}], body)
body = get("/publications?select=id,campaign_activity_at,citing_papers,has_campaign_parent&order=campaign_activity_at.desc,id.desc")
check("campaign_activity_at is the latest own or citing-paper admission",
      [(r["id"], datetime.fromisoformat(r["campaign_activity_at"])) for r in body]
      == [(publication_id, campaign_activity) for publication_id in sorted([target, neural, other], reverse=True)], body)
check("papers under a campaign have a campaign parent",
      {r["id"]: r["has_campaign_parent"] for r in body} == {target: False, neural: True, other: True}, body)
check("hidden citing papers do not count", {r["id"]: r["citing_papers"] for r in body}[target] == 2, body)

# Use a filtered embed as a semi-join: a paper appears once even when it cites
# the charter several times, and ordering/pagination apply to papers.
body = get(f"/publications?select=id,mentions:citations!inner()&mentions.target_key=eq.sci:sha256:{target}&order=accepted_at.desc,id.desc")
check("newest distinct public citing papers", [r["id"] for r in body] == sorted([neural, other], reverse=True), body)

# The Worker campaign lookup checks visibility, category types and keyset boundaries
# before returning the same public records used for publication pages.
roots = get("/rpc/campaign_catalog?p_kind=roots&p_limit=13", WORKER)
check("campaign roots include only admitted root campaigns", [r["id"] for r in roots] == [target], roots)
tree = get(f"/rpc/campaign_tree?p_roots={q('{' + target + '}')}", WORKER)
check("anonymous Worker lookup decodes the campaign root array", tree == {"rows": [], "partial": False}, tree)
target_arg = q("{sci:sha256:" + target + "}")
papers = get(f"/rpc/campaign_catalog?p_kind=papers&p_limit=51&p_targets={target_arg}", WORKER)
check("campaign papers include the distinct visible citing papers", [r["id"] for r in papers] == sorted([neural, other], reverse=True), papers)
boundary = "&p_before_at=" + q(papers[0]["accepted_at"]) + "&p_before_id=" + papers[0]["id"]
older = get(f"/rpc/campaign_catalog?p_kind=papers&p_limit=51&p_targets={target_arg}" + boundary, WORKER)
check("campaign papers keyset continuation", [r["id"] for r in older] == [papers[1]["id"]], older)
check("campaign featured threshold", get("/rpc/campaign_catalog?p_kind=featured&p_limit=3", WORKER) == [], "")

# Citations.
body = get(f"/citations?source_id=eq.{neural}&order=position.asc&limit=100")
check("outgoing citations", [(r["position"], r["target"], r["target_key"]) for r in body] ==
      [(0, f"sci:sha256:{target}", f"sci:sha256:{target}"), (1, "doi:10.1000/XYZ", "doi:10.1000/xyz")], body)
check("citation fields unchanged", body[0]["relations"] == ["supports"] and body[0]["reason"] == "Replicates"
      and body[1]["relations"] is None and body[1]["reason"] is None, body)
body = get(f"/citations?target_key=eq.sci:sha256:{target}&order=source_id.asc,position.asc&limit=100")
check("incoming citations exclude blocked source", sorted(r["source_id"] for r in body) == sorted([neural, other]), body)
body = get("/citations?relations=cs.{supports}&order=source_id.asc,position.asc&limit=100")
check("relations cs.{supports}", [r["source_id"] for r in body] == [neural], body)
first = get(f"/citations?target_key=eq.sci:sha256:{target}&order=source_id.asc,position.asc&limit=1")[0]
cont = q(f"(source_id.gt.{first['source_id']},and(source_id.eq.{first['source_id']},position.gt.{first['position']}))")
rest = get(f"/citations?target_key=eq.sci:sha256:{target}&or={cont}&order=source_id.asc,position.asc&limit=100")
check("incoming keyset continuation", len(rest) == 1 and rest[0]["source_id"] != first["source_id"], rest)

body = get(f"/citation_counts?target_key=eq.sci:sha256:{target}")
check("citation_counts", len(body) == 1 and body[0]["count"] == 2 and "refreshed_at" in body[0], body)
check("unknown target []", get(f"/citation_counts?target_key=eq.sci:sha256:{'1' * 64}") == [], "")
body = get("/totals")
check("totals", len(body) == 1 and body[0]["publications"] == 3 and body[0]["citations"] == 3 and body[0]["updated_at"], body)

# Account contributions and the legacy domain subset are both readable by anonymous clients.
for view, columns in [("account_votes", "publication_id,account_type,account_id,value"),
                      ("domain_votes", "publication_id,domain,value"),
                      ("votes", "eligible_accounts,eligible_domains")]:
    check(f"{view} readable", isinstance(get(f"/{view}?select={columns}&limit=1"), list))

# Public ratings expose the current signed record, never the private grant.
ratings = get(f"/ratings?publication_id=eq.{target}&rubric=eq.discovery%2F0.1&key_x=eq.{SEED['rater_x']}")
check("current rating only", len(ratings) == 1 and ratings[0]["revision"] == 2, ratings)
if ratings:
    rating = ratings[0]
    raw = base64.b64decode(rating["record_base64"], validate=True)
    check("rating bytes match the ID and assessment",
          hashlib.sha256(raw).hexdigest() == rating["id"] and json.loads(raw)["assessment"] == rating["assessment"])
    check("rating signature returned", len(base64.b64decode(rating["signature_base64"], validate=True)) == 64)
    check("grant ID kept private", "authorization_id" not in rating)
    details = get(f"/rating_details?rating_id=in.({rating['id']})")
    check("current details only", len(details) == 1, details)
    if details:
        detail = details[0]
        data = base64.b64decode(detail["record_base64"], validate=True)
        check("detail matches parent", detail["rating_id"] == rating["id"] == detail["details"]["rating_id"])
        check("detail bytes match digest and JSON",
              hashlib.sha256(data).hexdigest() == detail["id"] and json.loads(data) == detail["details"])
        check("details grant kept private", "authorization_id" not in detail)
check("no other paper ratings", get(f"/ratings?publication_id=eq.{neural}") == [])
check("private rating grants hidden", request("GET", "/rating_grants")[0] == 404)
for method in ("POST", "PATCH", "DELETE"):
    path = "/ratings" if method == "POST" else f"/ratings?publication_id=eq.{target}"
    status, _, body = request(method, path, body={"publication_id": target} if method != "DELETE" else None)
    check(f"{method} ratings denied", status in (401, 403, 405), (status, body))

    path = "/rating_details" if method == "POST" else f"/rating_details?publication_id=eq.{target}"
    status, _, body = request(method, path, body={"publication_id": target} if method != "DELETE" else None)
    check(f"{method} rating details denied", status in (401, 403, 405), (status, body))

# --- Writes denied -----------------------------------------------------------
for method in ("POST", "PATCH", "DELETE", "PUT"):
    path = "/publications" if method == "POST" else f"/publications?id=eq.{target}"
    status, _, body = request(method, path, body={"id": "x"} if method != "DELETE" else None)
    check(f"{method} denied", status in (401, 403, 405), (status, body))
status, _, body = request("POST", "/citations", body={"source_id": target})
check("POST citations denied", status in (401, 403, 405), (status, body))
check("catalog unchanged after writes", len(get("/publications?select=id")) == 3, "")

# --- Other schemas unreachable -------------------------------------------------
status, _, body = request("GET", "/publications", profile="sciscape_private")
check("private schema via Accept-Profile rejected", status == 406, (status, body))
status, _, body = request("POST", "/rpc/record_report", profile="sciscape_private", body={"p_id": target})
check("private RPC via Content-Profile rejected", status == 406, (status, body))
status, _, body = request("GET", "/publications", profile="public")
check("public schema rejected", status == 406, (status, body))
status, _, body = request("GET", "/signing_keys")
check("private table name not found in catalog", status == 404, (status, body))
status, _, body = request("GET", "/rpc/lookup_sources?id=" + target)
check("worker RPC not in catalog profile", status == 404, (status, body))

# --- CORS preflight ----------------------------------------------------------------
status, headers, _ = request("OPTIONS", "/publications", profile=None, headers={
    "Origin": "https://example.org", "Access-Control-Request-Method": "GET"})
check("CORS preflight", status in (200, 204) and "access-control-allow-origin" in headers, (status, headers))

# --- Worker lookup API ----------------------------------------------------------------
body = get(f"/rpc/lookup_sources?id={lookup}", WORKER)
check("worker lookup_sources lookup-only", body == {"descriptors": ["https://lookup.example/.well-known/sci/archive.json"]}, body)
check("worker lookup_sources blocked", get(f"/rpc/lookup_sources?id={blocked}", WORKER) == {"descriptors": []}, "")
check("worker lookup_sources unknown", get(f"/rpc/lookup_sources?id={'2' * 64}", WORKER) == {"descriptors": []}, "")
states = {k: get(f"/rpc/publication_page_state?id={SEED[k]}", WORKER)["state"] for k in ("target", "lookup", "blocked")}
states["unknown"] = get(f"/rpc/publication_page_state?id={'3' * 64}", WORKER)["state"]
check("worker page states", states == {"target": "catalog", "lookup": "lookup_only", "blocked": "blocked", "unknown": "unknown"}, states)
body = get(f"/rpc/prefix_lookup?prefix={target[:12]}", WORKER)
check("worker prefix_lookup", body["matches"][0]["id"] == target and body["has_more"] is False, body)
body = get(f"/rpc/prefix_lookup?prefix={blocked[:12]}", WORKER)
check("worker prefix_lookup excludes blocked", body["matches"] == [], body)
status, _, body = request("GET", "/rpc/prefix_lookup?prefix=abc", profile=WORKER)
check("worker prefix_lookup rejects short prefix", status == 400, (status, body))
body = get(f"/rpc/revocation_file?x={SEED['other_key_x']}&file=revocation.json", WORKER)
check("worker revocation_file", base64.b64decode(body) == base64.b64decode(SEED["revocation_b64"]), body)
check("worker revocation_file 404", get(f"/rpc/revocation_file?x={SEED['target_key_x']}&file=revocation.json", WORKER) is None, "")
check("worker timestamp_file 404", get(f"/rpc/timestamp_file?id={target}", WORKER) is None, "")
body = get("/rpc/sitemap_shards", WORKER)
check("worker sitemap_shards", body == [{"part": 0, "count": 3, "lastmod": body[0]["lastmod"]}], body)
body = get("/rpc/sitemap_entries?part=0", WORKER)
check("worker sitemap_entries", {r["id"] for r in body} == {target, neural, other}, body)
check("worker cache_versions", get("/rpc/cache_versions", WORKER)["moderation_event_id"] >= 1, "")
status, _, body = request("POST", "/rpc/record_submission", profile=WORKER, body={})
check("worker schema exposes no write RPC", status == 404, (status, body))

print(f"PostgREST contract: {PASSED} checks passed, {len(FAILURES)} failed")
for failure in FAILURES:
    print("  FAIL", failure)
sys.exit(1 if FAILURES else 0)
