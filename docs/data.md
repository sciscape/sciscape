# Sciscape data

Records, database contract, retention, export format, and migration rules.
Service behavior is in [DESIGN.md](../DESIGN.md); operating instructions are in
[supabase/README.md](../supabase/README.md) and [ops/README.md](../ops/README.md).

## Schemas and roles

| Schema | Contents | Reached by |
| --- | --- | --- |
| `sciscape_private` | Tables and contract functions | Edge Functions (direct SQL as `service_role`), operators (`sciscape_operator`) |
| `sciscape_catalog_v1` | Public read-only views | PostgREST, role `anon` (Worker forwards `/api/catalog/*`) |
| `sciscape_worker_v1` | Read-only lookup functions | PostgREST, role `anon` (Worker only; not forwarded to clients) |

| Role | Privileges |
| --- | --- |
| `anon`, `authenticated` | `SELECT` on catalog views; `EXECUTE` on `sciscape_worker_v1.*`. Nothing in `sciscape_private`. |
| `service_role` | `EXECUTE` on the contract functions listed below. No table privileges. |
| `sciscape_operator` | Block, clear, and report-review functions; `SELECT` on private tables (RLS policies). Grant to named operator logins. |

All private tables have RLS enabled with no policy for API roles. Contract
functions are `SECURITY DEFINER` with `search_path = ''`. Catalog views run
with owner rights, call only built-in functions, and read private data only
through the visibility views, so `anon` needs no other privilege.

## Records (`sciscape_private`)

| Table | One row per | Notes |
| --- | --- | --- |
| `settings` | Setting key | Policy version, TSA, proof bound, job backoff, lock TTL. Operator-editable. |
| `signing_keys` | Ed25519 key | JWK; its row lock serializes admission, revocation, and claim recording per key. |
| `publications` | Publication ID | `key_x`, `policy_version`, `registered_at`; catalog fields `accepted_at`, `manifest`, `signature`, `sci_json` are null or all set, written once (trigger). `metadata` and `search_text` are derived. |
| `locations` | (publication, descriptor) | `verified_at`, `policy_version`, `status` (`ok`, `unreachable`, `missing`, `invalid`), `last_checked_at`, browser report fields. |
| `citations` | (source, position) | `target`, `relations` (`text[]`, null when absent), `reason`, `target_key` from the TS library. Admitted publications only. |
| `account_claims` | Distinct signed claim bytes | Key, account, claim and signature bytes, `expires_at`, `checked_at`, `invalidated_at`. History retained. |
| `admission_claims` | (publication, claim) | Claims verified at admission. Never changed after admission. |
| `revocations` | Revoked key | First verified record and signature. Permanent. |
| `timestamp_proofs` | (signature hash, proof bytes) | Trusted `TimeStampResp` values for publication or revocation signatures; at most `settings.timestamp_proofs.max_per_signature` (4). |
| `block_events` | Block change | Append-only (trigger). Latest event per target decides. |
| `reports` | Report case | Identical open reports combine (`report_count`). |
| `jobs` | Work item | Unique `work_key`; `timestamp` and `source_recheck` kinds. |
| `verification_locks` | Publication ID | Transient. |
| `rate_limits` | Bucket | Transient, unlogged (GCRA). |
| `citation_edges` | (target digest, public source) | Derived from visible citing sources and includes targets awaiting admission. Source type and admission time support paper previews and citation counts. Statement triggers reconcile changed sources. The catalog reads campaign eligibility from the target at query time. Never exported; restore runs `refresh_citation_edges(null)`. |
| `active_blocks_cache`, `vote_counts_cache`, `citation_counts_cache`, `effective_campaign_parents_cache`, `effective_campaign_fields_cache` | Derived visibility, vote, citation, and campaign-graph aggregates | Statement-trigger-maintained materialized caches backing `active_blocks`, `vote_counts`, `citation_counts`, `effective_campaign_parents`, and `effective_campaign_fields`. Never exported; restore rebuilds them via `refresh_active_blocks()`, `refresh_citation_counts(null)`, `refresh_vote_counts(null)`, and `refresh_campaign_graph()`. |

Lookup-only publications keep only ID, key, descriptors, check times, policy
version, and status. Catalog entries add the signed bytes and admission claims.

### Visibility (one rule)

`sciscape_private.publication_visibility(id, key_x, accepted_at, blocked_by)`
is the single rule. `blocked_by` is `publication` (an active publication-ID
block) or `key` (the key is blocked directly, through any retained verified
association with a blocked `account`, or through a matching `domain_pattern`).
`visible_publications`, `visible_catalog`, and `permitted_locations` build on
it, and every read path uses those views: catalog views, `lookup_sources`,
`prefix_lookup`, `publication_page_state`, `timestamp_file`, and sitemaps.
`visible_publications` restates `blocked_by is null` as two hashed `NOT IN`
sets so the planner estimates it well; `tests/database/sql/053_citation_edges.sql`
checks that both forms select the same rows after each kind of block.
`sciscape_catalog_v1.publications` is a plain view over
`sciscape_catalog_v1.catalog_entries`, a security barrier holding visible
catalog rows and their cheap fields. Caller filters that are not leakproof run
only on those rows, and the derived fields are computed only for rows that
pass them (after `ORDER BY ... LIMIT` where possible). `catalog_entries` is
internal: no API role can read it and the Worker does not forward it; it is in
`sciscape_catalog_v1` because PostgREST follows view columns to foreign keys
only through exposed schemas. `tests/database/sql/054_catalog_barrier.sql`
checks that a non-leakproof filter never sees a hidden row.

Block targets (`sciscape_private.block(type, value, reason, operator)`):

| `type` | `value` | Effect |
| --- | --- | --- |
| `publication` | 64-hex ID (also before registration) | Hides that publication. |
| `key` | JWK `x` | Hides every publication of the key. |
| `account` | `<type>:<id>`, e.g. `domain:lab.example` (domain and github ids lowercased) | Key effect for every key with a retained verified claim for the account; refuses new claims. |
| `domain_pattern` | `*.<domain>` | Account effect for domain accounts ending in `.<domain>`, any depth, excluding `<domain>`. |
| `source` | Exact descriptor URL | Omitted from lookup; refused at submission. |
| `source_host` | Host or `*.<host>` | Same, by descriptor host. |
| `requester` | CIDR | Submissions refused. |

Revocation lookup ignores blocks. Claim expiry, claim removal, and revocation
never clear a block; `clear_block` restores access only if no other block applies.

## Edge Function contract

Connect with `SUPABASE_DB_URL` and run every call in a transaction that starts
with `SET LOCAL ROLE service_role` (works with the transaction pooler). Each
function is one transaction. `bytea` arguments are raw bytes.

Functions returning `jsonb` use one convention: `ok` (Boolean); on refusal,
`http_status` and an `error` object `{code, message, retryable}` matching the
API error format, plus `reason` for policy refusals. Invalid arguments
(programming errors) raise SQLSTATE `22023`; map them to `500`, never expose
the message.

### Submission (`POST /api/submit/publication`)

1. `rate_limit_take('submit:' || ip, 1000)` → `{allowed, retry_after_ms}`. Denied: `429`.
2. `check_request_blocks(p_id, p_requester_ip, p_descriptors text[], p_account jsonb, p_key_x)` → `{ok:true, allowed_descriptors}` or refusal `403 policy_refused`, `reason` ∈ `requester_blocked | publication_blocked | account_blocked | key_blocked | source_blocked`. Call before verification (without key) and after reading the manifest (with `p_key_x`).
3. `acquire_verification_lock(p_id, p_ttl_seconds default settings 180)` → `{acquired:true, owner_token, expires_at, ttl_seconds}` or `{acquired:false, retry_after_seconds}` (`429` with `Retry-After`). Use one fixed lease for the 150-second verification attempt. A live worker releases its lease when the attempt ends. A worker that dies can leave this publication ID busy until the lease ends. The default `Retry-After` hint is at most five seconds. Operators can set `submissions.verification_lease_seconds` to enable renewal with `renew_verification_lock(p_id, p_owner_token, p_ttl_seconds) → boolean`.

   Only an unexpired owner can renew. Transient renewal errors retry within the last confirmed deadline; a lost or expired lease aborts retrieval with retryable 409. The watchdog includes the acquire round trip. Database fences protect successful saves and submission failure-location writes. A successfully committed save is authoritative even if a renewal timed out while waiting for that transaction. Cleanup is bounded and never awaits a hung renewal. Verification timeouts return retryable 503. Clients should back off on retryable responses and respect `Retry-After`.
4. Verify. Use `reusable_locations(p_id, descriptors text[]) → text[]` to find archive descriptors that can skip a network check. Use `reusable_account_claims(key_x) → [{claim_id, account, expires_at, checked_at}]` for known associations. Record each newly verified claim with `record_account_claim(p_claim bytea, p_signature bytea, p_checked_at default now(), p_proven_at timestamptz default null)` → `{ok, claim_id, created, key_x, account, expires_at}`; refusals `422 claim_expired`, `422 revoked_key`, `403 policy_refused/account_blocked`. For a verified GitHub or Hugging Face repository use `record_provider_claim` with the same arguments and an explicit check time. The stored ownership check time controls cache reuse and is required by the publication and vote admission transactions. Record a failed recheck with `record_account_check_failure(key_x, type, id) → integer`.
5. `record_submission(p_lock_token uuid, p_id text, p_manifest bytea, p_signature bytea, p_sci_json bytea, p_policy_version text, p_locations jsonb, p_claim_ids bigint[] default '{}', p_qualifying_claim_ids bigint[] default '{}', p_citation_target_keys text[] default '{}', p_requester_ip inet default null, p_proof jsonb default null) → jsonb`
   - `p_locations`: `[{"descriptor": "https://…", "status": "ok"|"unreachable"|"missing"|"invalid", "checked_at"?: timestamptz, "reused"?: bool, "detail"?: text}]`. Only `ok` registers; failures update already registered rows; `reused: true` keeps the earlier `verified_at` and requires a current `ok` row.
   - `p_claim_ids` holds verified claims of the signing key for admission evidence. `p_qualifying_claim_ids` selects those that meet the GitHub, Hugging Face, registrable-domain, or personal ChatGPT Site publication rules. For a Site claim, the Edge Function must verify both claim files and the archive descriptor directly on the Site's HTTPS origin. The transaction requires a matching freshly verified descriptor among the passing locations.
   - `p_citation_target_keys[i]`: `target_key` for `sci.json` `citations[i]` (count must match).
   - Checks: lock owned and unexpired; `sha256(manifest) = id`; manifest schema and JWK; `sci.json` hash; current blocks; then locks key and publication rows, checks revocation, claim expiry, existing admission.
   - Success: `{ok:true, http_status, id, status, created?, accepted_at, reason?, message?, registered: [descriptor], skipped: [{descriptor, reason}]}`:

     | Outcome | `http_status` | `status` | `reason` |
     | --- | --- | --- | --- |
     | New admission (timestamp job enqueued, citations and admission claims stored) | 201 | `accepted` (`created: true`) | — |
     | Existing admission | 200 | `accepted` (`created: false`) | — |
     | Key revoked | 200 | `locations_recorded` | `revoked_key` |
     | No current qualifying claim | 200 | `locations_recorded` | `no_qualifying_association` |

   - Refusals: `409 verification_lock_lost` (retryable), `403 policy_refused` (`requester_blocked`, `publication_blocked`, `key_blocked`, `source_blocked`), `422 no_verified_location`, `503 source_unavailable` (retryable), `409 conflicting_state`.
6. `release_verification_lock(p_id, p_owner_token) → boolean` (always, in `finally`).

`record_location_check(p_id, p_descriptor, p_status, p_detail, p_checked_at) → {ok}` or `404 not_found` (source-recheck worker). Submission failure writes use `record_verification_location_check(p_lock_token, p_id, p_descriptor, p_status, p_detail, p_checked_at)`, which checks and holds the ownership row until the write commits; stale owners receive retryable 409.

### Revocations

- `record_revocation(p_record bytea, p_signature bytea, p_verified_at default now()) → {ok, http_status:200, x, status:"revoked", created, verified_at, signature_sha256}`. Idempotent; keeps the first record. Waits for and blocks concurrent admissions of the key.
- `revocation_file(p_x, p_file) → bytea | null` for `revocation.json`, `revocation.json.sig`, `revocation.json.sig.tsr` (concatenated retained proofs). Null means `404`.

### Timestamps

- `publication_signature(p_id) → bytea | null` (admitted only; null → `404`).
- `record_timestamp_proof(p_signature_sha256 bytea, p_proof bytea, p_gen_time, p_tsa text, p_source 'job'|'submission'|'revocation', p_trust_result jsonb) → {ok, status: retained|already_retained|limit_reached, retained_count}` or `404 not_found` (no admitted publication or revocation with that signature). Call once per proof that passed SCI protocol 6.8 under the trust policy. `already_retained` counts as success.
- `timestamp_proof_count(p_signature_sha256) → integer`; `timestamp_file(p_id) → bytea | null`.

### Reports

`rate_limit_take('report:' || ip, settings.reports.min_request_interval_ms)`, then
`record_report(p_id, p_kind 'mirror_failure'|'content', p_descriptor, p_reason) → {ok, http_status:202, report_id uuid, combined}` or `404 not_found`. Mirror reasons match `^[a-z][a-z0-9_]{0,63}$`; content reasons ≤ 2,000 characters. A mirror report records browser accessibility and enqueues one `source_recheck`; it never disables a location.

### Jobs (timestamp-jobs, source-recheck workers)

- `claim_jobs(p_kind, p_limit default 1, p_lease_seconds default 120)` → rows `(id, work_key, input, attempts, lease_token, lease_expires_at)`; `FOR UPDATE SKIP LOCKED`; expired leases are reclaimed.
- `complete_job(id, lease_token, result jsonb) → boolean` (false: lease lost).
- `fail_job(id, lease_token, error, retryable default true, retry_after_seconds default null) → {state: pending|dead, attempts, next_attempt_at} | null`. Backoff `30 s × 2^(attempts−1)`, capped at 6 h; `dead` after `max_attempts` (timestamp 20, recheck 5).
- `release_job(id, lease_token, delay_seconds) → boolean` returns the job without counting the attempt.
- `enqueue_job(kind, work_key, input, rearm default false, run_at) → id`; `schedule_source_rechecks(older_than interval, limit) → integer`.
- Timestamp job input: `{publication_id, signature_sha256}`. Skip acquisition when `timestamp_proof_count` > 0. Before each TSA request call `rate_limit_take` with the bucket and interval from `timestamp_authority`. On denial, wait or call `release_job`. All workers share the bucket and send at most one Open TSA request per second by default.
- `setting(key) → jsonb`; `timestamp_authority` = `{"url":"https://tsr.open-tsa.eu/","ca_certificate_url":"https://open-tsa.eu/certs/tsa-root.crt","rate_limit_bucket":"tsa:tsr.open-tsa.eu","min_request_interval_ms":1000}`.

## Worker contract

The Worker uses the Supabase anon (publishable) key only.

- `/api/catalog/{publications,citations,citation_counts,totals}`: forward `GET`, `HEAD`, `OPTIONS` to `<supabase>/rest/v1/<view>` with `Accept-Profile: sciscape_catalog_v1` (overwrite any client profile header); answer other methods with `405`. Views:
  - `publications`: `id, public_key, title, abstract, categories, keywords, display, accepted_at, admission_accounts, current_accounts, association_checked_at, revoked, descriptors, source_status, search_text, citing_publications, citing_publications_24h, citing_publications_48h, citing_publications_7d`.
  - `citations`: `source_id, position, target, relations, reason, target_key`.
  - `citation_counts`: `target_key, count, refreshed_at`. `totals`: `publications, citations, updated_at`. Totals are a shared snapshot, refreshed in the background only when dirty and at most once per five minutes; `updated_at` records its snapshot time. Each write transaction leaves one pending marker per totals snapshot. A refresh consumes only the markers visible to its count, so unrelated submissions can commit while a snapshot refreshes. The minute cron tick normally catches changes within five to six minutes (plus refresh time); existing HTML/edge caches can add their TTL. Other catalog reads and moderation visibility remain immediate.
- Lookups: `GET <supabase>/rest/v1/rpc/<fn>?args` with `Accept-Profile: sciscape_worker_v1`:

  | Function | Returns | Route |
  | --- | --- | --- |
  | `lookup_sources(id)` | `{"descriptors":[…]}` (empty for unknown or blocked) | `/api/publications/{id}/sources` |
  | `publication_page_state(id)` | `{id, state: catalog|lookup_only|unknown|blocked, accepted_at?}` | `/p/{id}` (200/302/404/410), `/reader` block check |
  | `publication_page_states(ids)` | `{<id>: catalog|lookup_only|unknown|blocked}` (up to 100 IDs) | `/p/{id}` batch citation target resolution |
  | `prefix_lookup(prefix)` | `{matches:[{id, state, title}], has_more}`; 12–63 hex, else `400` | `/p/{prefix}` |
  | `revocation_file(x, file)` | base64 text or `null` (404) | `/api/keys/{x}/revocation/{file}` |
  | `timestamp_file(id)` | base64 text or `null` (404) | `/api/publications/{id}/timestamps` |
  | `sitemap_shards()` | `[{part, count, lastmod}]` (50,000 per shard) | `/sitemap.xml` |
  | `sitemap_entries(part)` | `[{id, accepted_at}]` | `/sitemaps/publications-<part>.xml` |
  | `catalog_contributors()` | `[{account:{type,id}, name:string|null}]` across public research papers, alphabetized by display name or account ID, or `null` pending a visibility refresh | homepage contributor list |
  | `campaign_field_activity(p_limit)` | `{hours:24, fields:[…], active_fields:[…]}` from the rolling snapshot, or `null` when unavailable. `active_fields` includes subject-only rows with no campaign link. `fields` retains the linked-only list for older Workers. Each list returns up to five rows, three when the limit is omitted | homepage campaign sidebar |
  | `cache_versions()` | `{moderation_event_id, latest_admission_at, …}` plus snapshot timestamps and availability | cache validation |
  | `cache_versions(p_homepage=true)` | Moderation version and snapshot timestamps and availability for the default homepage | cache validation for the default homepage |
  | `homepage_feed(p_updated_at)` | Up to 21 latest paper cards from that visible snapshot generation, or `null` if it is unavailable | default homepage and pagination lookahead |
  | `campaign_member_papers(p_id, p_limit, p_before_at?, p_before_id?)` | `{papers:[…]}` newest first: papers that cite a charter in the branch and papers a charter cites (not with `supersedes`), each with `included_by` and `contributes_to` canonical campaign IDs; `null` for a non-campaign | campaign page feed, `/api/campaigns/{id}/preview` |
  | `campaign_member_previews(p_id, p_per_kind?)` | `{counts:{included, contributed, total}, groups:[{campaign_id, included, contributed, total, papers}]}` for the campaign and up to 48 immediate subcampaigns; included cards follow the charter's `sci.json` order, contributed cards are newest first | campaign page map and counts |

  The contributor RPC reads a single stored JSON value. Its background refresh runs independently of totals and follows the same minute schedule. It rebuilds when dirty or when a tracked current claim expires. Visibility changes withdraw the old result until the next successful refresh. The homepage includes the snapshot version and availability in its cache key and serves the paper feed even when the contributor snapshot is unavailable.

  The campaign activity job refreshes the 24-hour counts every five minutes, including when there are no admissions. Changes that can narrow visibility withdraw the result until refresh. A generation older than ten minutes expires. The Worker keys sidebar data by snapshot generation and includes its availability in the homepage cache key.

  Any database error → `503`.
- Submission routes: `POST` to `<supabase>/functions/v1/<function>` with `X-Sciscape-Gateway-Secret` and `X-Sciscape-Client-IP` (from `CF-Connecting-IP`).

- Verified file reads: the Worker calls gateway-authenticated `POST /functions/v1/read-publication` with `{id,path}`. The function uses `publication_page_state` and `lookup_sources` before and after retrieval and the existing guarded SCI reader; no new database schema or storage is required. `/p/{id}/README.md` exposes the full manuscript without browser JavaScript; supporting manifest files use the same path structure. Deploy the new function before the Worker.

## Retention

| Data | Retention |
| --- | --- |
| Publications, locations, citations, claims, admission claims, revocations, timestamp proofs, block events | Indefinite (evidence and moderation history). |
| Reports | Indefinite until the retention decision in DESIGN "Remaining decisions". |
| Jobs | Succeeded and dead jobs are kept; prune with SQL when needed. |
| `verification_locks`, `rate_limits` | Transient; never backed up. Idle buckets pruned hourly. |
| Backups, checkpoints | Outside Git, encrypted, in protected storage; schedule per DESIGN. |

Nothing stores bundle files other than the admitted manifest, signature, and `sci.json`.

## Export format

**Backup** (`ops/backup/backup.sh`): `sciscape-<UTC>.dump` (pg_dump custom
format of `sciscape_private`, transient tables' data excluded) and
`sciscape-<UTC>.json`:
`{"format":"sciscape-backup/1","dump","migration_version","sha256","row_counts":{table:n}}`.

**Checkpoint** (`ops/backup/checkpoint.sh`): a directory with one
`<table>.csv` per record table (RFC 4180 CSV with header; `bytea` as `\x` hex;
`jsonb` as JSON text; arrays as PostgreSQL array literals; times in ISO 8601)
from one `REPEATABLE READ` snapshot, ordered by primary key, and
`manifest.json`:
`{"format":"sciscape-checkpoint/1","schema":"sciscape_private","migration_version","excluded":[…],"tables":[{"table","file","rows","sha256","columns"}]}`
in foreign-key order. Excluded: `verification_locks`, `rate_limits`, generated
columns (`search_text`, `host`, `claim_sha256`, `proof_sha256`), and
`publications.metadata`. Restore rebuilds derived data with
`sciscape_private.rebuild_derived()`. `citations` is included because
`target_key` comes from the TypeScript library and cannot be rebuilt in SQL.

Restores require the same migration version and an empty target; blocks are
restored with `block_events`.

## Migration rules

- `supabase/schemas/*.sql` hold the current definitions by subject, applied in
  file-name order: `00_access_roles`, `05_common`, `10_publications`,
  `20_revocations`, `30_identity`, `40_timestamps`, `50_moderation`,
  `60_jobs`, `65_votes`, `66_ratings`, `67_citation_edges`, `67_rating_details`, `70_catalog`, `75_search`,
  `76_campaign_catalog`, `90_access_grants`.
- `supabase/migrations/<UTC timestamp>_<name>.sql` is the only path to a
  deployed database. Never edit or delete a migration once it has been applied
  to any shared environment; write a new one.
- To change the schema: edit the schema file, then write the migration
  (`supabase db diff -f <name>` against the declarative schemas, or by hand),
  and end it with any grants or revokes its new objects need (see
  `90_access_grants.sql`). Run `supabase/tests/database/run.sh`; it fails if
  migrations and schemas build different databases or if a private object is
  reachable by API roles.
- Migrations must be transactional and safe to run once. Role creation is
  guarded (`if not exists`) because roles are cluster-wide.
- Additive changes to `sciscape_catalog_v1` are allowed; removing or changing
  the meaning of a field requires a new `sciscape_catalog_v2` schema served
  alongside v1.
- Data backfills belong in migrations only when they are deterministic and fast;
  otherwise use a job.

### Proven publication time

The public catalog exposes `publications.proven_at`, the minimum `timestamp_proofs.gen_time` joined on the SHA-256 of the publication signature. The retention boundary accepts only trusted, verified proofs; no client-declared or admission time is substituted. Null means no proof is retained. New proofs change `cache_versions.latest_timestamp_proof_id`. This display field does not change admission-based feed ordering. Apply migration `20261110170000_catalog_proven_time.sql` before deploying the homepage that selects this field.

### Signed votes

See [voting.md](voting.md) for the wire format and counting policy.
`record_vote(bytea, bytea, bigint[], inet)` receives verified original JSON,
its signature, qualifying claim IDs, and trusted requester IP. It locks the
signing-key row, rechecks admission, revocation, blocks, claim ownership and
expiry, and commits the event, evidence, and current pointer atomically.
An exact current retry appends newly qualifying evidence without a new event
or pointer change. `vote_account_hints(text, text)` supplies previously retained
accounts for rechecking, even after expiry or invalidation.
The `65_votes.sql` schema precedes `70_catalog.sql`. `vote_events`, `vote_claims`,
and `current_votes` are permanent record tables included in both export formats.
`cache_versions` adds `vote_event_count`, `vote_claim_count`, and
`latest_claim_invalidation_at`.

### Signed discovery ratings

[Agent instructions and API examples](ratings/AGENT.md) cover the signed
`sciscape-rating/0.1` document. The Worker caches public lookups using the
catalog's normal moderation version and TTL. On a miss the read-only
`sciscape_catalog_v1.ratings` view returns the highest revision for each
(publication, rubric, model, key). It omits hidden targets and blocked or
revoked raters. A new rating does not flush unrelated catalog caches.

The [original signer](../supabase/migrations/20261225120100_first_discovery_rater.sql)
and [replicate signer](../supabase/migrations/20261225195000_discovery_replicate_rater.sql)
each have a grant for `discovery/0.1`. For a blind repeat, use the replicate
signer with the same model ID and a distinct run ID. Each signer starts at
revision 1, so both assessments remain visible. Filter by `key_x` and
`run_id` to distinguish passes. Restores preserve each grant's backed-up
state, including retirement. A database administrator can provision
additional grants with verified public keys. Use psql variables for the actual values.

```sql
insert into sciscape_private.rating_grants(key_x, rubric, rater_name)
values (:'key_x', 'discovery/0.1', 'Discovery Rater') returning id;
```

To stop submissions without erasing past work, retire that grant by ID.

```sql
update sciscape_private.rating_grants set retired_at = clock_timestamp()
where id = :'grant_id' and retired_at is null;
```

Retiring a grant leaves earlier ratings visible. To hide ratings from a compromised key, block or revoke the key. This affects the key’s other records as well.

Only the gateway-authenticated Edge Function validates the strict JSON and
signature before calling `record_rating(bytea, bytea, inet)` as service_role.
The function locks the active grant, serializes with signing-key revocation,
checks target visibility and blocks, and inserts an immutable event. It
retains the original record, detached signature, signer and grant ID, name
at acceptance, model, run UUID, both timestamps and the previous event ID.
The server derives the event ID from SHA-256 of the signed JSON bytes.
Exact current retries retain the first acceptance time. Both `rating_grants`
and `rating_events` are private and included in backups and checkpoints.

The optional `rating_details` attachment stores the exact signed bytes once, the detached signature, content digest, parent event ID, active grant and server acceptance time. The private table is included in backups. The read-only catalog view joins current visible ratings and parses `details` on demand. Select just the columns you need. The [agent guide](ratings/AGENT.md) covers batch submission through the Worker. Each batch uses one signing key and the same admission locks as summary revisions. Details have no effect on ordering or votes.

For combined batches the Edge Function verifies both sets of signatures and
passes the ordered arrays to `record_rating_batch(jsonb, jsonb, inet)` in one
transaction. Only the service role has permission to call it through the
application. The function uses the same admission checks as `record_rating`
and `record_rating_details`. A refusal rolls back all writes made by the
request, including changes to the ranking index. Previously accepted rows
survive retries with their original timestamps.

### Public keyword search index

With a D1 binding, the Worker uses FTS5 to find ordinary keyword matches for
`/`, `/api/search`, and the SCI CLI's existing catalog query. PostgreSQL still
checks visibility and supplies canonical display data for the selected IDs.
A D1 cursor retains its rank scale. Campaign scope, current-account and
publisher filters, vote and citation sorts, and queries with no positive terms use the
existing PostgreSQL path.

The search index is a derived projection. A Worker Cron Trigger applies
publication changes every five minutes. It acknowledges a revision only after
D1 commits the batch, and a bounded reconciliation pass updates the index for
moderation changes. A current PostgreSQL visibility check applies to every
result page, including between syncs.

### Edge search cards and visibility

The Worker builds complete public search cards and indexed account, category,
tag, campaign citation, and field facets in D1. Campaign labels, aliases, and
branch edges are projected separately. Once the new projection is complete,
ordinary browser search, the public search API, and the released SCI CLI request
shape read D1 directly. Existing cursors retain their backend. The default
homepage snapshot and broader PostgREST catalog interface have their own read paths.

A one-minute Worker trigger samples all active publication, signing-key and
source blocks in one PostgreSQL statement. Signing keys include keys blocked
through account and domain rules. D1 replaces the policy atomically, in order
by the source timestamp. Every search checks the policy's age and applies it to
candidate IDs, campaign metadata, and descriptors. When policy reaches five
minutes old, search returns a retryable error until it refreshes. Cards,
ranking counts, and campaign membership can lag independently.

During rollout the five-minute document trigger advances the card backfill in
bounded, fenced runs. The existing search continues serving until the first full
pass completes and fresh moderation is available. The same trigger handles
publication deltas and periodic reconciliation of derived display metadata.
