# Signed publication votes

Voting is a Sciscape extension, `sciscape-vote/0.1`, not a change to SCI 0.1.
A key signs an opinion about one exact publication. Sciscape verifies account
associations separately and decides how that opinion contributes to ranking.
No credits or review rewards are implemented.

## Record and submission

`POST /api/submit/vote` accepts multipart parts `vote.json`, `vote.json.sig`,
and optional `account.json`. The index descriptor advertises `vote_url`.

```json
{
  "schema": "sciscape-vote/0.1",
  "public_key": {"kty":"OKP","crv":"Ed25519","x":"<public key>"},
  "target": "sci:sha256:<publication digest>",
  "value": -1,
  "revision": 1,
  "reason": "The held-out evaluation includes training examples.",
  "review": "sci:sha256:<review publication digest>"
}
```

Required fields: `schema`, `public_key`, `target`, `value`, `revision`.
Optional fields: `reason`, `review`. Unknown fields (including `domain`) are
rejected. JSON follows SCI section 7: original UTF-8 bytes, no BOM or duplicate
keys. The raw 64-byte Ed25519 signature covers **all exact JSON bytes**, using
SCI section 5.1 checks. Maximum JSON size: 16 KiB. `value` is exactly `1`, `-1`,
or `0` (withdrawal). `revision` is a digits-only integer from 1 to 2147483647.
An upvote recommends the publication; a downvote recommends against it.
Neither is proof of scientific correctness.

`reason`, if present, is nonblank text of at most 1,000 Unicode code points,
using SCI section 4.2 character rules with TAB, LF and CR permitted. `review`
is a SCI publication reference; its format is checked, but its availability,
author, and substantive relationship to the target are not prerequisites for
voting. A full review can be published through the normal SCI workflow and
cite its target with the `reviews` relation. A vote may reference another
key's review. Sciscape stores no review bundle, only the reference.

`account.json` is an **unsigned discovery hint**, e.g.
`{"type":"domain","id":"reviewer.example"}`. It is never part of the signed
opinion. Sciscape checks the hosted signed claim and reuses recent verified
claims for the key. Registrable domains under the ICANN PSL policy, GitHub accounts, and Hugging
Face accounts qualify. Provider claims require a canonical repository ownership
check. GitHub claims use raw files and a direct HEAD request to the public repository page, outside the GitHub REST API quota. Hugging Face claims use Hub metadata to confirm the exact owner and Space name. Supply, for example, `{"type":"github","id":"octolab"}` or
`{"type":"huggingface","id":"OctoLab"}`.
Up to 16 retained, stale, or hinted associations are fetched per request, with a 120-second
network-verification budget. Unknown accounts cannot be discovered automatically;
submit a hint when establishing a new key's association.

The target must be an admitted public catalog publication. New nonzero votes
and nonzero updates need a current qualifying claim; known revoked or blocked
keys cannot vote. Each request is rate-limited before verification using the
existing submissions interval (initially one request per second per IP).

## Revisions, retries, and withdrawals

There is one current opinion per `(publication_id, key_x)`. A higher revision
replaces it. The identical current record rechecks account evidence and returns
200 without another vote event, ID, or revision. Newly verified qualifying
claims are attached idempotently to that existing event; signed bytes stay unchanged.
A different record with the same or lower revision returns 409 `vote_conflict`.
The database serializes updates and key revocation on the signing-key row,
including competing first votes. Gaps in revisions are allowed; signed votes
are independently verifiable and do not require a previous-event chain.

A withdrawal (`value: 0`) needs an existing vote but no renewed account claim.
It is retained as the current record, preventing replay of older opinions.
It does not delete the history. Reinstating a vote requires a higher revision
and current qualifying evidence. Revisions are local ordering assertions by
the key, not timestamps. Clients must coordinate when using the same key on
multiple machines or indexes; conflicts are not automatically overwritten.

Responses: 201 `{id, revision, created:true}` for a new accepted event; 200
with `created:false` for the exact current retry. `id` is SHA-256 of the exact
vote JSON bytes. Errors use the existing envelope: 400 malformed multipart
or hint; 403 policy block; 404 noncatalog target; 409 conflicting revision;
413 oversized request; 422 invalid vote, revoked key, missing association,
or withdrawal without an existing vote; 429 rate limit; 503 transient failure.

## Account contributions

For every current nonzero vote, retain the qualifying claim IDs verified at
acceptance or an exact resubmission. Resubmitting the same signed record can
attach renewed claims or newly discovered accounts without changing the opinion.
The API reuses recent valid checks and rechecks stale retained accounts,
including expired or invalidated claims. Automatic fetch attempts are limited
to once per hour per key/account, across callers and publications. An optional `account.json` hint gets first priority
and bypasses the background cooldown, allowing immediate recovery or discovery
of a new account. Rechecks remain bounded to 16 accounts/120 seconds;
if that budget expires after obtaining qualifying evidence, submission can
continue using that evidence. Transient fetch failures do
not invalidate previously verified evidence; definitive removal/invalidity does.
An exact retry with no qualifying claims still confirms the stored event, but
does not establish current scoring eligibility. Older superseded records remain
conflicts and cannot attach evidence or revive an earlier opinion.

Use the same `sci vote` command to resubmit an unchanged opinion, or
`sci vote --submit DIR --to INDEX [--account TYPE ID]` to preserve every signed
field without reconstructing the command. Revisions change only for a changed
opinion (or an explicitly chosen revision); no refresh flag is needed.
Signed votes are public, so third parties can also resubmit them and refresh
backend evidence, including accounts that subsequently associate with the key.

1. Exclude revoked keys and moderated keys/targets. Exclude an invalidated
   claim; ordinary expiry alone does not erase historical acceptance. The
   source rechecker also revisits fully lapsed claims retained for votes.
   Removing a hosted claim is not immediate revocation: the retained evidence
   can count until a later recheck invalidates it, consistent with publication
   identity checks. Known signed key revocations exclude votes immediately.
2. Exclude same-key self-votes. For each voting account, exclude it if the
   paper's signing key has any retained verified association to that account.
   Changing keys or allowing author claims to expire cannot evade this rule.
   Exception: votes cast through an account listed in
   `sciscape_private.author_vote_accounts` count on that account's own papers.
   Operators edit the list, call `refresh_vote_counts(null)`, and keep the
   public list in `web/content/VOTING.md` in sync.
3. Within each (account type, account ID) pair, sum each eligible key's current value once and take
   `sign(sum)`: +1, 0, or -1. Renewed/duplicate claims do not multiply a key.
4. Upvotes count accounts at +1; downvotes count accounts at -1; net score is
   their difference. One key associated with multiple qualifying accounts can
   contribute once through each account. Accounts with opposing keys may cancel.

Each account contributes at most one point in either direction. A GitHub account and
a Hugging Face account with the same handle count separately, even when one person controls both.

Use `order=vote_score.desc,accepted_at.desc,id.desc` on the publications API to order by net votes.
The catalog’s [Top voted](https://sciscape.io/?sort=voted) sort uses net account votes; [Smart sort](https://sciscape.io/?sort=rated) uses the sum of the five discovery scores.
Ranked pagination is a live view: score changes between requests may skip or
repeat publications, as with citation-based ranking.
Counts and vote reasons appear on publication pages; cards link to that list.
Report abusive vote content using the target publication's report action,
including the vote ID/key in the reason; operators can block the voter key.
Key blocking also hides that key’s publications and other votes. This first
version has no individual-reason redaction or vote-specific moderation target;
operators must account for that broader effect.

## Reads and storage

`GET /api/catalog/votes?publication_id=eq.<digest>&order=key_x.asc&limit=20`
returns current votes, including withdrawals and revoked-key opinions. Add
`key_x=gt.<last-key>` for the next page. Each row exposes `id`, `publication_id`,
`key_x`, `revision`, `value`, `accepted_at`, `reason`, `review`, `revoked`,
`eligible_accounts`, `eligible_domains`, `publisher_names`, `record_base64`, and `signature_base64`.
Names come from the latest checked, noninvalidated claim retained for each
eligible account of that vote; they are display labels, not identity identifiers.
Decode the original
bytes to verify; do not serialize the parsed JSON again. Eligible accounts do
not necessarily add a point: other keys on that account may cancel the vote.

`GET /api/catalog/account_votes?publication_id=eq.<digest>` returns
`publication_id`, `account_type`, `account_id`, and the net direction `value`.
The `domain_votes` endpoint and `eligible_domains` string array expose the domain subset.
`eligible_accounts` contains typed `{type,id}` objects. Catalog publications add `upvotes`, `downvotes`, and
`vote_score`. Public reads respect moderation; private evidence is not exposed.

PostgreSQL tables:

- `vote_events`: immutable exact `bytea` JSON and signature, hash, target, key,
  revision, value, and server acceptance time. One row per accepted change.
- `current_votes`: one pointer per key and target, including withdrawals.
- `vote_claims`: append-only links to account evidence verified on acceptance or
  resubmission. Duplicate links are ignored.

All three are included in backups/checkpoints. Public views are read-only;
only the verified Edge Function contract can write. Counts derive from current
opinions and evidence, independently of the immutable history. Retained
history provides an audit trail but does not implement a future credit ledger.

Deploy the signed-votes migration before the Edge Function and Worker. The
companion SCI CLI uses `vote_url` capability discovery and refuses older indexes
without that capability.

## Initial scaling limits

Scores are derived on reads, and the HTML cache uses the total accepted vote
event and evidence-link counts as part of its global version. This favors simple, consistent
results at initial catalog scale, but each new vote invalidates cached pages
and the count/aggregation work grows with stored votes. Before high-volume
voting, measure query plans and introduce transactionally maintained counters
and narrower cache versions. A plain maximum timestamp or sequence allocation
is not a safe replacement: transactions can commit out of allocation order.
