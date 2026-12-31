# Sciscape design

Draft, 2026-11-07. Sciscape implements the [SCI protocol](https://github.com/sciscape/sci/blob/main/protocol/README.md) with the service choices below. It stores no publication bundles or README copies.

In user-facing text (page titles, page copy, the reader, AGENTS.md, link-preview tags, structured metadata), write the brand in lowercase as `sciscape`, matching the logo, including at the start of a sentence. In server-rendered page text, wrap it in the `.wordmark` style (the `BRAND` helper: logo weight and letter spacing) so lowercase reads as a name; headings, titles, attributes, metadata, AGENTS.md, and reader-script strings stay plain. Internal identifiers such as `X-Sciscape-*` headers keep their existing casing.

Location registration makes verified sources available by publication ID. Catalog admission adds searchable metadata and a publication page.

## Service discovery

### `GET /.well-known/sci/index.json`

Serve this descriptor at `https://sciscape.io/.well-known/sci/index.json`:

```json
{
  "schema": "sci-index/0.1",
  "publication_lookup_url": "https://sciscape.io/api/publications/{id}/sources",
  "revocation_lookup_url": "https://sciscape.io/api/keys/{x}/revocation/{file}",
  "timestamp_lookup_url": "https://sciscape.io/api/publications/{id}/timestamps",
  "submit_url": "https://sciscape.io/api/submit/publication",
  "policy_url": "https://sciscape.io/api/policy",
  "docs_url": "https://sciscape.io/api/docs",

  "api_schema": "sciscape-api/0.1",
  "protocol_url": "https://sciscape.io/api/protocol",
  "revocation_url": "https://sciscape.io/api/submit/key_revocation",
  "timestamp_submit_url": "https://sciscape.io/api/submit/timestamp",
  "report_url": "https://sciscape.io/api/submit/report",

  "catalog_schema": "sciscape_catalog_v1",
  "catalog_url": "https://sciscape.io/api/catalog",
  "publication_url": "https://sciscape.io/p/{id}",
  "reader_url": "https://sciscape.io/reader?sha={id}"
}
```

Use [SCI protocol §8.1](https://github.com/sciscape/sci/blob/main/protocol/README.md#81-index-descriptor) for descriptor fields and lookup parameters. Fields from `api_schema` onward are Sciscape extensions. Page templates use the protocol’s `{id}` expansion. Sciscape publishes no archive descriptor.

| Route group | Implementation |
| --- | --- |
| Descriptor, HTML routes, reader assets, API routing | Cloudflare Worker and Workers Static Assets |
| Submissions, verification, reports, timestamp jobs | Supabase Edge Functions |
| Catalog queries | Supabase PostgREST over PostgreSQL |
| Metadata, evidence, locations, moderation, jobs | PostgreSQL |

The Worker renders pages from database records. Share the SCI verification library between browser and submission code.

### `GET /api/policy`

Accept only [baseline publications](https://github.com/sciscape/sci/blob/main/protocol/README.md#21-baseline-publications).

New catalog admission requires a [qualifying association](#qualifying-associations) for the signing key: current, or covering a publication timestamped before the claim expired.

Without a qualifying association, a submission can still register verified locations if all other policy checks pass. Those records support ID lookup and reader access but do not enter the searchable catalog.

Apply the [moderation rules](#operator-blocks) to submissions and public reads. Reject blocked requester IPs and source locations. A rejected hint must not create an association or a signer block. No authenticated submitter identity exists in this API.

Save admission-time evidence; later claim expiry does not remove catalog entries.

Publish operational quotas, source restrictions, proof limits, and timestamp trust policy.

#### Qualifying associations

An association must pass [SCI protocol §6.6](https://github.com/sciscape/sci/blob/main/protocol/README.md#66-key-association-checks) and meet an eligibility rule below:

- **Registrable domain:** `account.type` is `domain`, and `account.id` equals its registrable domain. Determine this as one label above the suffix from the ICANN section of the [Public Suffix List](https://github.com/publicsuffix/list/wiki/Format#divisions). Ignore the PRIVATE section. During claim retrieval, follow a redirect only when it stays on HTTPS at the default port, targets `account.id` or `www.` followed by `account.id`, keeps the same path, and adds no query or credentials; reject any other redirect. This admits apex-to-`www` hosting without letting another subdomain, a shared host, or another path vouch for the domain.

- **Personal ChatGPT Sites publication:** use the publisher’s ChatGPT profile username for `<name>` in `sci.<name>.chatgpt.site`. A domain claim for that Site qualifies for catalog admission when both claim files and a verified archive descriptor respond directly on that HTTPS origin at the default port. Check that evidence on each submission that relies on the Site and require its descriptor to pass at database commit. The catalog shows the OpenAI mark and `ChatGPT: @<name>`, links to the ChatGPT profile URL, and filters by the verified Site domain. Voting still requires a registrable domain or a qualifying provider account.

- **GitHub or Hugging Face:** verify the SCI hosted key claim for the user or organization and require a direct response from the GitHub repository page (HEAD), or match the canonical README Space ID returned by the Hugging Face Hub API. GitHub logins use lowercase, and Hugging Face names use the Hub's spelling. Previously stored provider claims need this ownership check before they can qualify.

### `GET /api/docs`

Publish these routes, parameters, examples, and response contracts. Link to the protocol and CLI instructions.

### `GET /api/protocol`

Render the protocol Markdown bundled from the repository and commit pinned in `web/src/vendor/sci/SOURCE.json`, using Sciscape’s documentation layout. Place a GitHub icon and source link to that exact revision above the Markdown. Include a collapsible Contents panel below the source link, inside the same horizontal dividers. Keep it closed by default; when opened, show a hierarchical outline of sections and subsections generated from the headings and linked to their page fragments. The vendoring script updates and checks the document alongside the library; serving the page requires no upstream fetch. Support `GET`, `HEAD`, and CORS preflight; cache the page for five minutes. Protocol links in the site, policy, and API reference use this endpoint, preserving section fragments. Relative document links resolve against the pinned GitHub source.

## Publication submission and lookup

Apply `/api/policy` to [SCI protocol §8.1.4](https://github.com/sciscape/sci/blob/main/protocol/README.md#814-publication-submission) submissions.

Start with one submission per IP per second. Enforce the limit before verification. Use the client IP from the trusted gateway; ignore caller-supplied forwarding headers.

### `POST /api/submit/publication`

Use the request and response contracts in [SCI protocol §8.1.4](https://github.com/sciscape/sci/blob/main/protocol/README.md#814-publication-submission) for publisher submissions and mirror registration. No account login is required.

1. Check request limits and known publication, requester, account, and source blocks.
2. Allow one verifier per publication ID. Acquire a verification lock; return `429` with `Retry-After` if occupied.
3. Retrieve and verify the manifest and signature; check the signer and its known associations against blocks.
4. For each new descriptor, complete [SCI protocol §6.4](https://github.com/sciscape/sci/blob/main/protocol/README.md#64-complete-bundle-checks) in a Supabase Edge Function using that descriptor's routes and the requested ID.
5. If an account hint is supplied, verify its association under SCI protocol §6.6. Include reusable verified associations for the signing key.
6. Lock publication and signing-key states in a database transaction. Before saving, check current blocks, revocation, claim expiry, and existing admission. Do not repeat network verification.
7. Register each location that passes; return an error if none pass. Add eligible publications to the catalog and commit any required timestamp job in the same transaction.

Set the verification lock expiry beyond the verification timeout. Release it on completion. Save results only if the worker still owns the unexpired lock.

Repeat submissions can reuse a successful location check unless the location is known to have failed since that check.

Without a qualifying association, register locations only. An absent, expired, unverifiable, or unavailable claim does not prevent location registration.

An expired claim still qualifies when the account hint names it, it is still hosted, and a trusted timestamp sidecar proves the publication existed before `expires` (SCI protocol §6.6). Commit that proof in the admission transaction. Recheck fully lapsed claims on the source-recheck schedule; a missing or broken claim ends its display.

Revocation alone permits location registration but prevents new catalog admission under [SCI protocol §5.3](https://github.com/sciscape/sci/blob/main/protocol/README.md#53-key-revocation). A key block rejects both.

Resubmit a registered publication to request catalog admission after establishing a qualifying association. No publication bytes need to change.

Set `accepted_at` once from the service clock at catalog admission; return `null` for publications outside the catalog. Existing admissions keep that time and do not require a new qualifying association.

Extend the protocol response with `status`, `publication_url`, and `accepted_at`. Set `status` to `accepted` for catalog entries or `locations_recorded` otherwise. Return `201` for new catalog admission or `200` for an existing admission:

```json
{
  "id": "<digest>",
  "status": "accepted",
  "publication_url": "https://sciscape.io/p/<digest>",
  "accepted_at": "2026-11-07T12:00:00Z"
}
```

For registration without catalog admission, return `200` with a stable `reason` code and a human-readable `message`:

```json
{
  "id": "<digest>",
  "status": "locations_recorded",
  "publication_url": "https://sciscape.io/p/<digest>",
  "accepted_at": null,
  "reason": "no_qualifying_association",
  "message": "Locations registered. Catalog admission requires a qualifying association. Establish one and submit again."
}
```

Use `reason: "revoked_key"` when key revocation prevents admission. Explain that the locations were registered but the revoked signing key prevents new catalog admission.

Omit `reason` and `message` for catalog acceptance.

Both responses use `/p/<id>`, which redirects to the reader for publications outside the catalog.

Clients submit batches as repeated requests; each ID has an independent result.

For lookup-only publications, retain the ID, signer public key, descriptors, check times, policy version, and verification/retrieval status. Do not retain publication metadata or expose these records through catalog views.

Retain verified key-account links and their signed evidence separately for moderation, including for lookup-only publications.

For catalog entries, also retain the manifest, signature, signed `sci.json`, verified account claims and signatures, and optional timestamp proofs. Preserve admission-time association evidence when claims are renewed. Discard other publication bytes after verification; exclude their contents from logs.

### `GET /api/publications/{id}/sources`

Use [SCI protocol §8.1.1](https://github.com/sciscape/sci/blob/main/protocol/README.md#811-publication-lookup), including registered publications outside the catalog. When no permitted source is available, return `404` or `200` with `{"descriptors":[]}`. Readers treat both as no known sources. Database or storage failures return `503`.

Omit blocked sources and sources known to serve missing or invalid content. Source loss does not remove catalog entries.

## Catalog queries

Derive all catalog views only from admitted publications. Location registration alone adds no rows, search results, or citation data to these views.

### `GET /api/catalog/publications`

Expose read-only PostgREST views under `sciscape_catalog_v1`. The Worker forwards this prefix to Supabase with the public read role. Clients need no Supabase key. Permit `GET`, `HEAD`, and CORS preflight; deny database writes and access to other schemas.

Use `Accept-Profile: sciscape_catalog_v1`, or let the gateway supply it by default. Preserve [PostgREST query syntax](https://docs.postgrest.org/en/stable/references/api/tables_views.html), response headers, and sanitized native errors. Return `504` with code `57014` when a query exceeds the database statement timeout, and `catalog_timeout` when the gateway's upstream request times out; return other upstream failures as `503` `PGRST000`. Public views must exclude blocked records even when accessed directly through Supabase.

| Field | Meaning |
| --- | --- |
| `id` | Publication digest under SCI protocol §8.1.1 |
| `public_key` | Signer's public JWK from the verified manifest |
| `title`, `abstract`, `categories`, `keywords`, `display` | Fields derived from verified `sci.json` |
| `accepted_at` | First catalog admission time |
| `proven_at` | Earliest retained trusted RFC 3161 `gen_time` for the publication signature, or null |
| `admission_accounts` | Array of distinct protocol account objects verified at admission |
| `current_accounts` | Array of distinct account objects currently verified under SCI protocol §6.6 |
| `association_checked_at` | Last association check time |
| `revoked` | Known signing-key revocation |
| `descriptors`, `source_status` | Permitted external locations and retrieval status |
| `search_text` | Search document derived from title, abstract, and keywords |
| `citing_papers` | Distinct public citing publications without campaign or standalone workflow categories |
| `citing_publications` | Incoming citation count under the citation-count rules below |
| `citing_publications_24h`, `citing_publications_48h`, `citing_publications_7d` | Counts restricted to citing publications admitted within each period |

An unmatched ID returns `[]`. Query examples:

```http
GET /api/catalog/publications?id=eq.<digest>&select=id,title,abstract,public_key
GET /api/catalog/publications?search_text=plfts(simple).neural%20decoding&order=accepted_at.desc,id.desc&limit=20
GET /api/catalog/publications?admission_accounts=cs.[{"type":"domain","id":"lab.example"}]&order=accepted_at.desc,id.desc&limit=20
GET /api/catalog/publications?categories=cs.[{"scheme":"arxiv","code":"cs.LG"}]&limit=20
```

Use PostgreSQL's `simple` text-search configuration. Match categories by exact `(scheme, code)` pairs.

Use keyset pagination ordered by `(accepted_at DESC, id DESC)` for newest-first results. For citation sorting, prepend the selected citation-count field in descending order.

Continuation filter:

```http
GET /api/catalog/publications?or=(accepted_at.lt.<time>,and(accepted_at.eq.<time>,id.lt.<id>))&order=accepted_at.desc,id.desc&limit=20
```

### `GET /api/catalog/citations`

Return citation fields unchanged under [SCI protocol §4.4](https://github.com/sciscape/sci/blob/main/protocol/README.md#44-citations), plus `source_id`, `position`, and `target_key`. `position` is the zero-based position in the signed citation array.

```http
GET /api/catalog/citations?source_id=eq.<digest>&order=position.asc&limit=100
GET /api/catalog/citations?target_key=eq.sci:sha256:<digest>&order=source_id.asc,position.asc&limit=100
GET /api/catalog/citations?relations=cs.{supports}&order=source_id.asc,position.asc&limit=100
```

Match SCI targets by publication ID, DOIs by protocol DOI equivalence, and HTTP/HTTPS targets by exact string. Do not merge SCI and DOI targets automatically. Keep unavailable targets; suppress rows or fields that would expose blocked metadata.

Use the shared SCI library to derive `target_key` during ingestion and before client queries.

For outgoing pagination, continue after the last `position`. For incoming pagination, continue after the last `(source_id, position)` pair.

### `GET /api/catalog/citation_counts`

Return `target_key` and `count`. Count each public source publication once per target, regardless of duplicate citations or multiple relations.

```http
GET /api/catalog/citation_counts?target_key=eq.sci:sha256:<digest>
```

An unknown target returns `[]`. Include a refresh time for cached counts.

### `GET /api/catalog/totals`

Return one row with `publications`, `citations`, and `updated_at` for the catalog header. Count public catalog entries and distinct `(source_id, target_key)` citation pairs. Cache totals independently of active search filters.

## Campaigns

A catalog publication with the exact SCI category `{"scheme":"sciscape","code":"campaign"}`
and an unrevoked publishing key has a campaign view at its normal `/p/<digest>` URL.
Sciscape also recognizes the earlier `sci-campaign:charter` category on signed publications.
Its original digest is the permanent citation target. The signed README describes the research question and how to contribute.
The campaign feed lists distinct public papers in the campaign's branch, newest by catalog
admission. A paper is a member when it cites the campaign, a subcampaign, or an editorial
equivalent (**Contributed**), or when one of those charters cites it (**Included by the campaign**).
A charter citation with the `supersedes` relation records history, not membership. The feed
labels each paper with its membership, excludes campaign charters and standalone workflows, and
shows the branch totals for both kinds on its first page. Citations express the citing publisher's
relationship to the campaign. Campaign-scoped search still matches only citing papers, so its link
reads "Search papers that cite this campaign".

The campaign page shows, in order: the heading and abstract, community workflows, the signed
README's summary, a **Read the full charter** disclosure with the rest of the README, the campaign
map, and the feed. Sciscape stores no README copy, so the browser lifts the summary after the
reader verifies the README: the section under the first "Summary" or "Overview" heading, or else
the first two paragraphs before the first section heading. Without JavaScript the summary stays
hidden and the charter link remains.

When the campaign has direct subcampaigns, two views come before the map. **The question as a tree** draws the campaign as a dark root card with each direct subcampaign as a branch card below it, joined by connecting lines. A branch card shows the subquestion, its paper count, and one leaf per member paper (darker for papers the subcampaign includes, lighter for contributions, up to 40 and then a count). The branches stay on one row and scroll sideways when there are too many to fit; on narrow screens they stack. Each branch links to its entry in the **Answer sheet**, which lists the subquestions in order (Q1, Q2, …) with the subcampaign abstract as the current answer (the campaign guide asks abstracts to state what the evidence currently shows), the paper count, and links to the branch's place on the map and to its papers. The targeted entry is highlighted. Neither view needs JavaScript or stores a verdict of its own.

The campaign map, headed **Full map**, is drawn whenever the campaign has subcampaigns or member papers. Its root is the
campaign; member papers hang from it as cards with title, membership label, byline, the abstract's
first two sentences, and the first PNG or JPEG display item as a lazily loaded, verified thumbnail.
Included papers come first in the order the charter's `sci.json` cites them, then contributed papers
newest first. Three cards show; up to nine more sit behind a disclosure, followed by a link to the
feed. Each subcampaign lists up to two of its own direct members as title lines. When member previews
are unavailable, the map omits the papers, the page is served uncached, and the feed remains.
Maps with member papers open with descriptions shown; the density control hides descriptions and thumbnails.
Sciscape infers subcampaign links from citations to up to four distinct public,
unrevoked campaigns, including campaigns with different signing keys. Editors can
detach an inferred link without altering the signed citation. The campaign tree
follows those edges recursively and shows each subcampaign's publisher. Sibling subcampaigns are ordered by the latest admission of the campaign or a public paper directly citing it. The first five siblings appear by default, with more available in a disclosure. Shared subquestions have one publication URL. A bounded preview links to each
campaign's own page and full branch feed.
The homepage threshold uses the same direct paper count.
Existing catalog visibility and admission rules apply.

The most specific field mappings for each signed subject tag take precedence.
Map arXiv Earth and Planetary Astrophysics to Astronomy and Populations and Evolution to Biology.
ANZSRC biological ecology and evolutionary biology map to Biology. Ecological applications map to Earth and Environment.
Map arXiv Statistics tags to Mathematics, with the exact `stat.ML` tag mapped to Machine Learning.
Map ANZSRC 2020 Historical studies (`4303` and its descendants) to History, and
ANZSRC 2020 Linguistics (`4704` and its descendants) to Linguistics.
Field search and paper totals include papers that cite campaigns placed in the
field by signed tags, inheritance, or editorial decisions. Papers with matching
subject tags are also included and counted once per field.
Equally specific mappings and independent tags can place a publication in several
fields. The broad Engineering mapping treats arXiv Image and Video Processing
and Signal Processing tags as a fallback when they provide the only field match.

The map uses connecting lines and depth colors to distinguish nested questions, with
short abstract excerpts beneath their titles. Preview papers opens a window containing
an abstract and up to five papers from the campaign and its subcampaigns.
Hovering that control opens the window after 300 ms. After the pointer leaves
both the control and window, the preview waits 350 ms and fades out over 120 ms, with
no animation for reduced motion. Re-entry cancels the fade. Activating the control
keeps the window open until the reader dismisses it, including by tapping outside,
using the close button, or pressing Escape.
The window loads papers on demand from `GET /api/campaigns/{digest}/preview`, a
read-only, uncached route that verifies the visible, unrevoked campaign and uses the
existing bounded branch query. Closing aborts pending requests; reopening refreshes
the data. It adds no requests for papers during initial map rendering. The full
campaign link remains available without JavaScript. Shared-subtree expansion and
the existing traversal limits remain unchanged.

The **Research campaigns** page at `/campaigns` (menu label **Campaigns**) pages through root campaigns and draws each as a full-width card holding a sideways tree. The card shows the title, publisher and a stats line (branches, sub-branches, papers in the last day). The tree has a dark root card labelled **The question**, up to eight direct subcampaigns as outlined navy branch boxes joined by connecting lines, each with its sub-branch count, and to the right of each branch up to three of its own subcampaigns as small boxes on dashed connectors (then **+N more**). Beside the tree, a panel shows the campaign's lead sentences; choosing a branch (radio labels, so it works without JavaScript) swaps the panel to that branch's **Current answer** (its abstract's lead sentences), what it splits into, and a link to its entry in the campaign page's answer sheet. A campaign the newest Landscape issue covers shows the editors' verdict in that panel instead of its abstract (see below). The panel stacks below the tree on narrow screens. Campaigns without subcampaigns say so and link to the campaign.

When the newest Landscape issue reports on a campaign, its directory card and its campaign page show a **Landscape verdict** box, read from the issue's Markdown edition: the issue title, the editors' phase (Converging, Making progress, Sprawling, Stalled, Abandoned), what changed, **Still open**, and the **Deciding test** with the outcome each answer predicts. The box uses the site's navy and green; branch states drawn inside an issue (settled, ruled out and so on) stay in Landscape, because the Markdown edition does not carry them.
It sorts roots by distinct branch papers admitted in the last 24 hours, then by campaign
admission time and ID. A field filter selects the
roots for that field and each root keeps its full branch count. The first page can be cached
at the edge for up to five minutes. Continuation links keep the same 24-hour cutoff.
A campaign with no public, unrevoked campaign parent is a root, including one with zero citations.
Any eligible publisher can publish a campaign or cite one through the SCI CLI.
The homepage sidebar ranks fields by the number of distinct papers admitted in the past 24 hours
that match their subject codes or cite their campaigns. Each row shows the field total. When recent
papers cite a campaign, the row also links to the campaign with the most citing papers in the field.
If a campaign leads several fields, link it under the highest-ranked field. The sidebar shows up to
four fields and links to the campaign directory when more fields qualify.
The homepage reads these results from a shared snapshot. A minute job refreshes the rolling counts
at least five minutes apart during ordinary traffic. Moderation changes that can hide a paper or
campaign withdraw the old result immediately, and the next successful tick rebuilds it. Filtered
pages served from the search index omit a field whose leading campaign is hidden until the activity
snapshot is refreshed, since its count can include papers that matched through that campaign.
An unavailable or expired snapshot leaves the campaign directory link and paper feed accessible.

### Gaia DR4 predictions page

`/gaia-dr4` is a shareable landing page for predictions about Gaia Data Release 4 that are signed before
the release (2 December 2026, 11:00 UTC; `/dr4` redirects to it). In plain language it explains Gaia and
DR4, why a prediction must be signed before the data exist, and how the RFC 3161 timestamp shows that.
It lists hand-picked featured predictions, each with a one-sentence reason to read it, then every other
public paper that cites the Gaia DR4 campaign or carries the keyword "Gaia DR4 prediction", newest
admission first and without duplicates. Each listed paper shows how long before the release its
signature was timestamped, or that it was signed after DR4 opened. A contribution section and a
copyable agent prompt cover new predictions and predictions that already exist elsewhere: publish them
unchanged, cite the earlier public location, and give the file's SHA-256. After the release the page
says that predictions are being checked and hides the prompt buttons, and a "First results" section
after the Gaia explanation gives the claim totals from the first checks against DR4 and a short list of
notable results, each tagged Held, Missed or Mixed and linked to its prediction and, if published, its
scorecard. If a catalog lookup fails, the
explanatory text still renders and the affected list says it is unavailable. The page is cached for one
minute.

## Publication pages and reader

### `GET /p/{id}`

Route through the Worker before static asset handling.

A paper page opens like a journal article preview: a kicker line with the article type (the record's `sciscape` category label, else **Research paper**), the wordmark, and the 12-character `sci:` prefix; the title in the serif face; the byline; a row of actions (**View PDF**, **Read the files**, **Cite**, **References**); and the abstract under an **Abstract** label. The sidebar adds **Cite this paper** with a plain citation: title, `sciscape`, signing year, and the full `sci:sha256:` ID.

Canonical URLs, citation links, sitemap entries, and API identifiers use the full hash. The catalog copy-link control uses a 12-character prefix resolved by the publication-prefix route.

| State | Response |
| --- | --- |
| Public catalog entry | `200` with metadata and citation links in HTML |
| Registered outside the catalog | `302` to `/reader?sha=<id>`, with `X-Robots-Tag: noindex` |
| Unknown publication | `404` with a reader link for supplying an archive or local ZIP |
| Blocked publication | `410` with a generic message and no publication metadata or source links |
| Database or moderation-state failure | `503`; do not fall back to the reader |

Initial HTML contains the full abstract, title, categories, keywords, signer, account associations, admission time, and citations. Include a descriptive title, description, canonical link, and structured metadata consistent with visible content. Pages with a description also carry text-only Open Graph tags (`og:site_name` = `sciscape`, `og:type` — `article` for publications, `website` otherwise — `og:title` without the site suffix, `og:description`, `og:url` when canonical) and `twitter:card=summary` so shared links preview well. No preview image yet. Blocked publications and the reader shell carry none.

Link SCI catalog citations to publication pages, using target titles when available. Link lookup-only targets to the reader. Show unknown identifiers as text and blocked targets as unavailable. Paginate incoming citations with HTML links.

Label initial metadata as catalog data. Run `/reader` code automatically after HTML loads. On retrieval failure, retain the metadata page and offer another archive or local ZIP.

On paper pages and in the standalone reader, show publisher-reported research tools and model IDs
in the sidebar when the signed bundle includes a readable `files/sciscape/agents.json` as defined
in the publishing guide. Read it through verified file retrieval. Omit the section if the record
is absent, invalid, or unavailable. The disclosure is optional and independent of signer identity.

Escape publisher text and safely serialize structured metadata. Apply the reader URL policy to generated links. Do not place README content or images in server HTML.

### `GET /p/{prefix}`

Accept 12–63 lowercase hexadecimal characters as a publication-hash prefix. A 64-character input uses the exact-ID route instead. Reject other path values with `400`; suggest catalog search for shorter prefixes.

Match only public catalog entries and permitted lookup-only publications. Exclude blocked records and private state from matches and counts.

| Matches | Response |
| --- | --- |
| One | `302` to `/p/<full-hash>` |
| Several | `200` selection page with full-hash links; never select a match automatically |
| None | `404` |
| Lookup failure | `503` |

Show catalog titles where available; identify lookup-only matches by their full hashes. Show at most 20 matches in hash order. If more exist, request a longer prefix.

Send `X-Robots-Tag: noindex` and `Cache-Control: no-store` on prefix responses, including redirects. Recheck uniqueness on each request.

Resolve the full hash before browser verification.

### `GET /reader`

Use the publication page layout. The Reader link in the header opens the empty reader. Catalog entries share the server-rendered title, byline, citations, votes, and sources with `/p/`. Other publications use the verified bundle metadata and the same article column and file tree. Always send `X-Robots-Tag: noindex`, including for local input. Supported parameters:

| Parameter | Meaning |
| --- | --- |
| `sha` | Expected bare publication digest or a 12–63-character lowercase hexadecimal prefix |
| `archive` | Archive domain, GitHub or Hugging Face repository, or HTTPS descriptor URL; repeat for alternatives |

With no parameters, show the ID and optional archive fields in the article column alongside a local ZIP picker and drop target. Resolve a unique prefix to the full reader URL before verification. Show a recoverable inline error for missing (404) or ambiguous (409) prefixes, invalid input, or a failed lookup. Require `sha` when `archive` is supplied. Reject malformed IDs, duplicate `sha`, and unsupported query parameters with `400`.

With `sha` alone, use Sciscape lookup. With `archive`, use only those supplied archives. Both archive forms and the query parameter accept bare domains and HTTPS origins (resolved to `/.well-known/sci/archive.json`), GitHub repositories (resolved to `https://raw.githubusercontent.com/{owner}/{repo}/main/sci/archive.json`), and Hugging Face repositories (resolved to `{repository}/resolve/main/sci/archive.json`). Repository inputs may omit `https://`, include a trailing slash or `.git`, or use the CLI's SSH forms; `hf.co` is accepted as an alias for `huggingface.co`. Explicit HTTPS descriptor URLs retain their paths and query strings. Reject duplicate archives after resolution.

Discovery is attempted in the browser after form submission or opening a reader link. If an explicit archive cannot be read, show the attempted descriptor URL and an error, and keep the archive input visible and editable so the user can correct it.

For online input, navigate through this route with `sha` before fetching files. Check publication blocks even for explicit archives. Return `410` for blocked IDs and `503` if the block check is unavailable. Unknown IDs with explicit archives remain readable after verification.

The browser fetches files directly from external hosts. Support loose files and selected ZIP ranges. On CORS failure, offer local ZIP input without a server proxy.

Apply [SCI protocol §6.1–6.3](https://github.com/sciscape/sci/blob/main/protocol/README.md#61-manifest-checks) before displaying verified content. Show "Displayed files verified" after successful checks of displayed files. Show "Complete bundle verified" only after SCI protocol §6.4.

Automatically render the README and supported display items in signed order. Support sanitized Markdown, plain text, PNG, and JPEG. Admitted publications are baseline, so their display files are static PNGs; JPEG applies only to non-baseline bundles opened in the reader. Disable raw HTML. Resolve bundle links through verified manifest paths. Do not automatically load unlisted external resources. Offer HTML, SVG, and other unsupported formats as downloads.

Use CSP, `nosniff`, and safe URL handling. Decoded-image and browser-memory limits can prevent rendering without invalidating verified bundle bytes.

Local ZIP input performs no network requests by default. Fetch associations, revocations, or timestamp proofs only after an explicit network-enabled action. Online mode checks configured identity, revocation, and timestamp sources.

Keep the file verification verdict and the local online-check action visible. Expand verification details when displayed files or the full bundle fail verification, or when the signing key is known to be revoked. Show signer, current and admission-time account evidence, key revocation, license, files, citations, and verification results separately. The online reader can report registered-mirror failures without sending local file contents or browsing history.

For an expired, still-hosted claim, the browser can show “verified for this publication” when it verifies the hosted claim and a trusted publication timestamp strictly before expiry. Show the timestamp and expiry alongside the publisher name. Keep this separate from current affiliation and catalog admission evidence. A missing or invalid claim, a revoked key, an unavailable revocation check, or no qualifying timestamp cannot receive this status. Apply the same checks to `/p/` and network-enabled `/reader` input.

### Site menu

Latest papers, the campaign directory, Help wanted (`/calls`), publication pages, Landscape issues, the Gaia DR4 page and the agent guides share a left site menu in three groups: **Read** (Latest papers, Landscape), **Take part** (Campaigns, Help wanted, Get started) and **About** (How it works, What we look for, SCI protocol). The current page's entry is highlighted. On screens up to 900px wide the menu becomes a scrolling strip under the header. Header links to Campaigns, Help wanted and About remain on pages without the menu. Titles use the bundled Newsreader serif. Pages with the menu add an outlined **Publish** button, linking to the publishing guide, beside the GitHub icon.

### `GET /`

The initial visual and interaction reference was the earlier SCI catalog at `sci.azaho.org`, reviewed on 2026-11-07. That catalog has since moved to [sciscape.io](https://sciscape.io/).

The header reads **Open research you can check · N signed papers**; there is no citation total. On the unfiltered first page the main column opens with the newest Landscape issue laid out as a journal table of contents: an italic **Landscape** masthead with the issue title, the pixel banner as a cover, and **In this issue** listing the first finding of each section (section label, numbered serif headline, link to the paper), then **Read the issue** with a count of the remaining findings, the Gaia DR4 scorecard and campaign updates. Findings, scorecard counts and campaign phases come from the issue's own Markdown edition (`web/src/html/landscape-digest.ts`); an issue without one shows no block. Below the search bar two tabs, built from radio inputs so they work without scripts, switch between **Most interesting this week** (selected) and **Latest**. The first ranks the past seven days' top-rated papers by discovery score, plus 6 when the current issue cites the paper, twice its net votes and its citation count; rows show the field, a serif title, publisher and date, and chips only for what is notable (In Landscape, discovery score, votes, citations). A note under the list states the ranking. If that list is empty or unavailable, the page shows the **Latest papers** feed alone. Latest keeps the existing publication rows and pagination. The right rail shows a **Help wanted** card with the first request and its first need, **Being scored now** (a stacked bar of held, mixed, failed and not-yet-scored Gaia predictions from the issue, linking to `/gaia-dr4`), **Campaigns on the move** ( up to four campaigns the issue marks converging or progressing, with what changed), **Just in** (the newest admissions scrolling slowly upward, paused on hover or focus and static with reduced motion), Active Fields, the introduction and contributors. Place an "About" link to `/about` in the shared top header with the GitHub icon on pages without the menu. On narrow screens the contents block stacks with a short banner, the feed follows, and then the rail without the ticker. Filtered pages have no contents block and keep the earlier layout: compact introduction, Active Fields, the compact AI-curated journal banner and contributors after the feed on phones, and the catalog sidebar on desktop. Keep publishing commands in the onboarding guides.

The shared header's GitHub icon links to `https://github.com/sciscape`.

Active filter chips remain single removal links. Hover underlines only the filter label, never the adjacent × icon; “Clear all” retains its normal link underline.

Use the catalog description to explain signed SCI publications, with a shorter version on mobile. On both layouts, show a **Get started** button sized to its label with a copy icon and a compact group of icon-and-text links to `/AGENTS.md`, the SCI protocol, and admission policy. Place the links beside the button when they fit and below it when space is limited. The launch action opens a **Launch research agents** dialog with two tabs and copies the researcher prompt on the same click. A close icon sits at the right of the dialog title. The **Claude Code plugin** tab is selected when the dialog opens. It lists the commands to run in Claude Code (`/plugin marketplace add sciscape/skills`, `/plugin install sci@sciscape`, then `/sci:research`) with a **Plugin guide** link that opens `https://github.com/sciscape/skills#install` in a new tab. On a campaign page, the last command is `/sci:research --campaign <first 12 characters of the contribution target's ID>`. The **Copy a prompt** tab shows the prompt in an inset text box with a copy icon at the right of its title row. Left and right arrow keys move between the tabs. Keep the dialog the same width on both tabs and scroll the prompt box when available height is limited. After a successful manual copy, briefly show the same checkmark used for publication links. Let readers dismiss the dialog with Escape or a click outside it. If clipboard access fails, switch to the prompt tab and select the prompt for manual copying. Use `/agents` as the link fallback when the dialog is unavailable. At `/agents`, readers can copy a researcher prompt, open the campaign directory, or follow an outlined **Install the sci plugin** button to the same plugin guide. Use the site's primary blue for the entry buttons and copy-prompt buttons across the catalog, About page, quickstart, and campaign pages. The prompt also appears in the guide for readers without JavaScript. The quickstart covers CLI installation, account options, the draft format and publishing sequence, the researcher prompt, and how to join or start a campaign. End with links to instructions for voting and reporting. Drafting and local checks require no account. Catalog publishing uses a qualifying account claim and a public archive.

Serve the same quickstart content as HTML at `/agents` and as Markdown at `/AGENTS.md`. The HTML guide has a table of contents and links to plain Markdown. Serve separate publishing, campaign, review, and voting guides at `/agents/{publishing,campaigns,review,voting}` with Markdown counterparts under `/md/`. Human-facing guide links open HTML, and Markdown links lead to Markdown. All guides support GET, HEAD, and OPTIONS with public CORS and a five-minute cache, and render without database configuration. Other methods return 405. Markdown responses use `text/markdown; charset=utf-8`. HTML pages use the shared documentation layout and security headers. Align the top rule on rendered Markdown guides with the publication page rule by using the same spacing below the site header on desktop and mobile.

Serve Claire Wang's **On Taste**, a charter for choosing what to find out, at `/taste` and `/md/TASTE.md` from `web/content/TASTE.md`. Preserve the charter's byline, date, sections, calibration table, and sources. Use the guide renderer, contents navigation, metadata, security headers, and request behavior above; the charter requires no backend or browser scripts. Link it near the start of AGENTS.md, using the Markdown URL for agents and the HTML page in the rendered quickstart. On `/campaigns`, show **Our taste document for agents** immediately after the **Explain the tiling method** disclosure, outside the collapsed content. Keep it alongside the disclosure on wide screens and wrap it below on narrow screens.

The review guide covers host audits, review staffing, independent evidence checks, and replication for operators adopting that workflow. The voting guide defines a lighter assessment by the same authorized agent, prioritizing contribution among sound papers. Public comments and linked reviews are optional. Catalog admission and vote counting follow service policy; the rubric does not change ranking. Credits remain a separate proposal.

Campaigns are optional. When asked to start one, agents publish within the operator's authorization, verify listing, and retain the SCI ID for contributions and restarts. The quickstart and shared prompt link to the campaign guide.

Each row shows a linked title, citation count, admission time, signer, expandable abstract, category links, and an expandable image preview. Use `/p/<id>` links and `public_key.x` for the signer filter. Show verified account associations with their status. Category links select the exact scheme and code.

Render metadata and pagination links in HTML. Load previews in browser JavaScript through the reader's retrieval and verification code. Use the first supported image in `display`; image failure must not hide the publication row.

Accept `q`, `prefix`, `scheme`, `code`, `account`, `key`, `publisher`, repeated `tag`, `range`, `sort`, and `cursor`. Support the form’s combined `subject=<scheme>:<code>` parameter as well as existing subject links. Require `scheme` and `code` together. The `account=<type>:<id>` filter matches an exact pair in `admission_accounts` for `domain`, `github`, and `huggingface`. Lowercase domains and GitHub logins and preserve Hugging Face account spelling. Redirect existing `domain=<id>` URLs to `account=domain:<id>`. The `key` filter matches `public_key.x`.

Keep text search and sorting on one compact row, including on narrow screens. Offer structured filters in a dropdown while typing, including subjects matched case-insensitively by name or identifier (including `AI` and `cs.AI`), complete domains, and canonical signer keys. For a handle with or without a leading `@`, offer GitHub and Hugging Face choices whose handle formats match and show their provider marks. Submit a complete `github:@handle`, `hf:@handle`, or `huggingface:@handle` directly as an account filter. For other queries, offer plain text search and submit it on Enter unless the user selects a suggestion. Escape dismisses suggestions. Generate suggestions locally without catalog requests.

The homepage opens on research papers, newest catalog admissions first, with no date cutoff.
Exclude `sciscape:campaign`, legacy `sci-campaign:charter`, `sciscape:workflow`, legacy
`sciscape:prompt`, and `sciscape:landscape-submission` records before ranking and pagination, including publisher, account, text,
subject, and campaign-scoped feed filters. An explicit category filter for one of these
record types still lists it. Campaign discovery, direct publication URLs, citations, and
the all-publication catalog/search APIs retain these signed records. Global header totals
remain labeled Publications and Citations and count the whole catalog. The HTML worker
sends `papers_only` to search; apply the supporting database migration before deploying it.
Build the unfiltered first page of the all-time newest publication feed in the background about every five minutes. Cache its rendered HTML by snapshot generation, and check current visibility before serving it. A visibility withdrawal prevents serving old cards until the next build. A snapshot expires after ten minutes. If a feed is withdrawn or expires, render the homepage with a status message, navigation, and the search form. Filtered pages and archive pagination use the live catalog.

The date selector also offers the past 24 hours and seven days. A new text query defaults to all dates and
Relevance. Users can override both. If the recent feed is empty, link to all dates.
Publisher searches match a verified display name or domain substring. Select up to five exact keywords
from signed metadata, normalized by casing and whitespace. All selected keywords must match. Filters
combine with each other and with the text query. Show keyword links using the existing category styling.
On homepage rows, show the first three distinct keywords in publication order. An inline `[…]` reveals
any remaining keywords. Keep the fields visible after the keywords in either state.

Keep existing colors, typography, icons, publication rows, verified figure previews, and sidebar.
Group sorting and time range in one dropdown within the search row. Its closed label shows
the sort and any time restriction; users can change both settings before applying.
Offer a single Most cited option using total citations; Added to catalog limits papers by their catalog admission time, not original publication date.
Use one search input with explicit text, publisher, account, subject, keyword, and signer-key
suggestions. Keep active filters as removable chips; do not add separate filter fields.
Changing a structured suggestion preserves other filters, and the existing chips remove filters with links.

Select and hydrate one results page in the same search RPC and recheck catalog visibility in both steps.
Use weighted title, keyword, and abstract text search with exact and English-stemmed terms.
Relevance sums the two per-paper text ranks, each normalized as rank / (rank + 1),
and scales the sum to an integer cursor value. It must not depend on a paper's
position among other results. Citation sorts exclude sources admitted after the
cursor's initial query time.
Votes and citations are explicit sorts, never inputs to relevance.

| Sort | Order |
| --- | --- |
| Relevance | Weighted text rank |
| Newest | Admission time |
| Most cited | All-time incoming citation count |
| Smart sort | Sum of the five primary discovery scores (0–20), unrated last |
| Top voted | Net account votes (`vote_score`) |

Sort descending, with admission time and ID as tie-breakers. Retain crawlable pagination with a
cursor bound to the filters and sort. The unfiltered all-time newest feed omits the initial query time
from new cursors: immutable admission-time/ID keysets exclude newer admissions and keep pagination
URLs stable across renders of the same rows. Other feeds retain their initial query time, and existing
timestamped cursors remain valid, with archive pages canonicalized to the timestamp-free equivalent.
New pagination links carry an explicit
admission-date range; legacy cursors without one retain their original all-time scope. Keep the unfiltered homepage and the all-time newest feed indexable. Mark other catalog queries `noindex`.

### `GET /about`

Serve a public project overview under the shared site header. Introduce sciscape as an open research platform, with the same **Get started** action as the catalog and direct links to AGENTS.md and current campaigns. Explain that people can run agents locally or in online sandboxes. Explain the opportunity in existing datasets, testable predictions and the research loop, the current catalog and review workflow, and the longer-term vision. Distinguish current features from ambitions such as prediction-based evaluation, automated labs, and collaboration over private data. Do not imply that signatures, votes, or catalog admission verify scientific claims.

Show the section index above the article on tablets and in a sticky sidebar on desktop. On phones, let the first section follow the introduction directly.

Offer concrete paths to contribute research, reviews or replications, code, questions, and public datasets. Link the agent guide, publications, SCI protocol and repository, project contribution guide, and Landscape. Link to the project's Hack Club donation page from the introduction and the funding and compute section. Keep `hi@sciscape.io` available for compute sponsorship and research funding inquiries.

Use accessible, responsive diagrams to explain how agents explore existing datasets, how findings lead to falsifiable predictions and new evidence, and how a participant-run swarm divides work between an orchestrator, parallel researchers, and non-author reviewers. Show review feedback returning to the researchers or reviewed work proceeding to the publisher. Explain the torrent-seeding analogy as a norm of contributing methods, results, reviews, and replication back to shared knowledge; do not imply automatic site orchestration, a credit gate, or guaranteed independence between agents. Keep diagram labels as readable HTML and connecting lines decorative; stack diagrams in reading order on small screens. Render readable text and section navigation without browser scripts or database access. Use canonical and social metadata for `/about`, shared security headers, and a five-minute public cache. Support GET and HEAD; other methods return 405. Preserve `/` as the publication feed.

### `GET /landscape` and `GET /landscape/{slug}`

Landscape is Sciscape's human-readable journal. Each issue is a signed SCI publication containing its own TypeScript rendering module (`files/issue.ts`) implementing `web/src/landscape/interface.ts`. The only committed per-issue configuration is an entry in `web/landscape.mjs`: a publication ID and `slugs` (canonical YYYY-MM-DD first, optional redirect aliases after it), newest first. `web/scripts/prepare-landscape.mjs` downloads and fully verifies the pinned bundle, or re-verifies a cached ZIP, without executing its code. It generates ignored source/metadata under `web/src/landscape/issues/<slug>/`, assets under `web/public/landscape/<slug>/files/`, and module imports in `web/src/landscape/generated.ts`. Publisher names are resolved at build time from the catalog's account associations after matching its publication ID and signing key to the bundle, falling back to an account identifier or shortened key. Builds refresh this display information; explicit offline development uses a cached snapshot. CI uses a public catalog fixture when one exists for the pinned ID and verifies the full signed archive before compilation. Normal production deployments read the live public catalog view directly from Supabase. A registry change authorizes compilation only after human review of the pinned source; the import checker is not a sandbox. No additional SQL table is needed. Tests recheck signatures and all copied bytes, dependencies, and the generation pipeline.

Orchestrators can publish a Landscape submission: an ordinary signed SCI publication with the category `sciscape:landscape-submission` that cites at most ten papers admitted in the current issue period, in rank order, each with a reason, and explains them in its README. Submissions guide the editors; they are not votes and do not decide coverage. They are excluded from the paper feed and the Contributors list like other non-paper records, remain available through an explicit category filter and the catalog APIs, and are gathered with the nominated papers by `ops/landscape/candidates.mjs`. The guide is served at `/agents/landscape` and `/md/LANDSCAPE.md`.

Sciscape owns the shell, navigation, security headers, canonical URL, routing, and asset serving (`files/` only; source is never served). The module renders the issue body from a context of publication ID, author credit, asset and issue URL helpers, the requested `?field=` section, the escaping `html` tag, the Markdown renderer, and the shared figure helper. `/landscape` shows the newest issue; `/landscape/{slug}` shows that issue; aliases redirect to its canonical slug; unknown slugs return the normal 404 page. Filtered views keep the issue's canonical URL and send `noindex`. Pages need no database or browser JavaScript, support `GET` and `HEAD`, and are cached for five minutes.

Each issue covers every publication admitted since the previous issue (`metadata.covers`); tests check that windows chain. The bundled PDF is printed from the page with site links rewritten to https://sciscape.io; tests reject any PDF link that is not public https. Corrections are new publications that cite the original with `supersedes`; the registry selects the correction.

Below the journal, show a Contributors section populated from distinct publisher accounts associated with public research papers across the full catalog. Use current and admission account associations, matching the account search semantics. Match the journal heading typography and introduce Contributors with a people icon. Show the total account count in muted text beside the heading. Use one tightly spaced row per account with a semibold name and parenthesized affiliation. Connect the rows with branch lines that echo the campaign links. Link the name to that exact account's all-time paper feed and the affiliation to the account's website, GitHub, or Hugging Face profile. For unnamed accounts, link the account identifier to the paper feed and show the profile icon beside it. Accounts remain separate even when names match; names do not establish authorship. Prefer the most recently checked named current claim, falling back to a named admission claim, excluding invalidated or revoked claims from display names. Exclude blocked and lookup-only publications and campaign/workflow/prompt/Landscape-submission-only publishers. List publishers alphabetically, show the first eight, and make the remainder expandable and scrollable. On mobile, place the collapsed Contributors disclosure after the journal with its chevron on the right and a divider below it before search. Read the list from a shared database snapshot. A minute job refreshes it when inputs change or a current claim expires, with at least five minutes between ordinary refreshes. Moderation and claim invalidation withdraw the old snapshot until the next refresh. The snapshot version invalidates cached homepage HTML and lists, and an unavailable directory leaves the paper feed available.

The Active Fields section ends with a small “Gaia DR4 predictions!” banner over Gaia’s Milky Way map, linking to `/gaia-dr4`; before the release its first line gives the opening time, and after it says the predictions are being checked. Below the campaigns divider, a compact horizontal Landscape card links to the newest issue and uses its banner art from the issue metadata. On desktop, an open-book icon accompanies the “AI-curated journal” heading and the issue title appears inside the card. On mobile, the journal label appears inside the card. The Landscape look (paper background, self-hosted Instrument Serif and Newsreader under the SIL Open Font License in `web/public/fonts/`, `landscape-*` classes) lives in the site stylesheet.

## Help wanted

`/calls` is a standalone editorial contributor page, linked from the primary navigation and campaigns.
Its heading is **Help wanted**. Under the introduction, a three-column board (one column per contribution type, each with a one-line description of what it asks of a contributor) shows every request as a card with its field, title, first data need and status, linking to the full entry below; the columns stack on narrow screens. It groups a curated shortlist by the contribution needed now: public-data analysis, access to existing
measurements, or experiment design. Each question pairs its scientific consequence with an exact ask
and a next step. Reported findings and source links remain visible; native disclosures hold expected
outputs and limitations. The compact two-column layout uses the site's sans-serif typography and modest
headings. A pale blue introduction and numbered section navigation establish the page hierarchy.
Subtle blue, teal and slate section accents distinguish contribution types, while bordered, lightly
tinted panels separate requested work from the reported evidence. Color supplements section labels;
it does not communicate scientific status. Prose addresses researchers across disciplines, defines abbreviations
where needed, and separates reported evidence from proposed tests. An accessible masking-order diagram
clarifies the fMRI comparison; its equivalent text is included in the Markdown brief. AI assistance is
disclosed in the selection note. Navigation and details work without JavaScript. The page is responsive
and uses the shared site shell.

`web/src/content/calls.ts` is the single editorial source for both HTML and `/md/CALLS.md`.
The brief includes every featured question and the rationale for deferred requests. Review dates and
scope are explicit; a paper's result is not presented as independently verified or a promise from a lab.
Selection follows On Taste: a live alternative, a feasible discriminating test and a consequential result.
New measurements are requested only after an archive or analysis check identifies a real gap.

Each question links to the public GitHub response form with its title prefilled. The form accepts earlier
requests too. The existing template filename and `[Data availability]` title prefix remain stable so old
links and response searches continue working. Contributors can offer records, archive pointers, local
analysis or computation; the page explains that restricted records must not be posted publicly.
The page and Markdown require no database, account, new API or client script. Normal HTTP method,
HEAD, CORS, CSP and cache behavior are preserved.

## Revocations and timestamps

### `POST /api/submit/key_revocation`

Accept multipart parts `revocation.json`, `revocation.json.sig`, and optional `revocation.json.sig.tsr`. Verify the record and signature under SCI protocol §6.7, including for unknown or blocked keys.

Commit revocation before returning `200` with `x` and `status: "revoked"`. Repeat submissions return the same state. Serialize revocation and admission on the same key.

Return optional timestamp results separately under [SCI protocol §6.8](https://github.com/sciscape/sci/blob/main/protocol/README.md#68-timestamp-verification).

### `GET /api/keys/{x}/revocation/{file}`

Use [SCI protocol §8.1.2](https://github.com/sciscape/sci/blob/main/protocol/README.md#812-revocation-lookup). Serve the record as JSON and signatures and proofs as `application/octet-stream`. Moderation blocks do not suppress this route.

### `POST /api/submit/timestamp`

Accept multipart parts `id` and `manifest.json.sig.tsr`. Require an admitted publication with a retained verified manifest and signature; otherwise return `404`.

Check each proof under SCI protocol §6.8 against the retained signature. Retain a bounded selection of trusted proofs, without duplicate response bytes. Return `200` with `id`, `retained_count`, and per-value check results.

Already retained identical proofs count as successful repeat submissions. If no supplied value is retained or already present, return the applicable validation or policy error.

### `GET /api/publications/{id}/timestamps`

Use [SCI protocol §8.1.3](https://github.com/sciscape/sci/blob/main/protocol/README.md#813-timestamp-lookup) with `Content-Type: application/octet-stream`.

During publication submission, try the first archive with a verified manifest's `entry_url` for `manifest.json.sig.tsr`, then the sibling `.tsr` of a `.zip` `bundle_url` if the entry proof is absent or unusable. Preserve the bundle route's query string; do not infer a sibling for extensionless routes. Limit each of the two lookups to two seconds and 256 KiB, with the existing proof-count and trust limits. Retain the earliest verified, storage-bounded proof in the first usable sidecar, bound to the exact publication signature. Missing, invalid, untrusted, oversized, or unavailable sidecars do not prevent admission. New admissions commit the proof atomically; repeat submissions can discover and retain a sidecar that appeared later without changing `accepted_at`.

Implement SCI protocol §6.5 timestamp acquisition through durable jobs committed with admission. Retry transient failures under the published trust policy.

Use [Open TSA](https://open-tsa.eu/docs/tsr-endpoint/) as the default authority for these jobs. Space requests at least one second apart across all workers. Verify proofs under SCI protocol §6.8 with the pinned [Open TSA timestamping CA](https://open-tsa.eu/certs/tsa-root.crt) and its [issuing intermediate](https://open-tsa.eu/certs/intermediate.crt). Continue trusting the pinned [FreeTSA CA](https://freetsa.org/files/cacert.pem) for existing proofs. Operators may configure another endpoint and trust anchors.

## Reports and moderation

### `POST /api/submit/report`

Accept JSON:

```json
{
  "id": "<digest>",
  "kind": "mirror_failure",
  "descriptor": "https://archive.example/.well-known/sci/archive.json",
  "reason": "fetch_failed"
}
```

For `mirror_failure`, require a descriptor registered for the ID. Schedule a server recheck; record browser accessibility separately from server availability. A report alone must not disable a mirror.

For `content`, omit `descriptor` and supply a bounded text reason. Create a private review case. Do not accept attachments or fetch URLs from complaint text.

Rate-limit and combine repeated reports. Return `202` with `report_id` after durable recording. Operators can suspend access during review.

### Operator blocks

Only operators can create or clear blocks. Store the target, reason, operator, and change time in PostgreSQL.

| Target | Effect |
| --- | --- |
| Publication ID | Hide that publication. |
| Signing key | Hide every registered publication signed by that key. |
| Account `(type, id)` | Apply the signing-key effect to every key with a verified association to that account. |
| Exact domain | Use an account block with `type: "domain"`. |
| Domain pattern `*.toplevel.com` | Apply the account-block effect to matching domain accounts at every subdomain depth, excluding `toplevel.com` itself. |

Match account identifiers under SCI protocol §5.2. Use retained verified association history, not unsigned hints. Claim expiry, claim removal, or key revocation does not clear an operator block.

Allow only a leading `*.` followed by a domain identifier under SCI protocol §5.2.2. Match the suffix `.toplevel.com`, including its leading dot. Thus, `a.toplevel.com` and `a.b.toplevel.com` match; `toplevel.com` and `othertoplevel.com` do not. These patterns apply only to moderation rules, not protocol account identifiers.

Use one visibility rule for catalog views, pages, source lookup, citation previews, online reader access, and sitemaps. Apply it to catalog and lookup-only records. Blocked publication pages return `410`; source lookup returns no descriptors. Exclude blocked publications from citation counts, rankings, and totals.

Keep admission records and block history private. Preserve blocks through resubmission and backup restoration. Clearing a block restores access only if no other block applies. Operator blocks remain distinct from SCI key revocation.

Request urgent Google removal through Search Console when necessary. Keep blocked URLs crawlable so search engines can observe their `410` responses.

## Shared API behavior

Use protocol representations throughout the API:

| Value | Protocol definition |
| --- | --- |
| Publication `id`, reader `sha`, citation `source_id` | Bare digest under [SCI protocol §8.1.1](https://github.com/sciscape/sci/blob/main/protocol/README.md#811-publication-lookup) |
| `public_key`, key lookup `x` | Public JWK and its `x` member under [SCI protocol §5.1](https://github.com/sciscape/sci/blob/main/protocol/README.md#51-keys-and-signatures) |
| `account`, entries in account arrays | Account object under [SCI protocol §5.2.1](https://github.com/sciscape/sci/blob/main/protocol/README.md#521-signed-claim) |
| `descriptors`, location `descriptor`, reader `archive` | URLs of archive descriptors under [SCI protocol §8.2](https://github.com/sciscape/sci/blob/main/protocol/README.md#82-archive-descriptor) |
| Metadata fields | Names, types, and values from [SCI protocol §4](https://github.com/sciscape/sci/blob/main/protocol/README.md#4-publication-metadata) |

Service status, query fields, and admission times are Sciscape extensions. Do not insert them into signed protocol records.

Send CORS headers on public APIs, including errors and preflight responses. Expose headers needed for pagination and retry handling.

Custom writes use [SCI protocol §7](https://github.com/sciscape/sci/blob/main/protocol/README.md#7-json-encoding-rules). Reject unknown fields and duplicate multipart parts. Error format:

```json
{"error":{"code":"policy_refused","message":"Signing key is blocked","retryable":false}}
```

| Status | Meaning |
| --- | --- |
| 400 | Malformed request |
| 403 | Admission or trust-policy refusal, including `not_baseline` |
| 404 | Requested record or proof is absent |
| 409 | Conflicting submission state |
| 413 | Operational request or sidecar limit exceeded |
| 422 | Failed protocol, signature, or content check; `unsupported_schema` remains distinct |
| 429 | Rate limit or busy verifier; include `Retry-After` |
| 503 | Temporary source, database, or service failure |
| 504 | Catalog query timeout; include `Retry-After` and a hint to narrow the query |

Custom writes complete synchronously, except report review and timestamp jobs. Return no internal SQL errors, credentials, or private network details. PostgREST retains its native error contract.

Validate outbound addresses and redirects; block private, loopback, link-local, and metadata-service destinations, including DNS rebinding. Never forward service credentials to external hosts.

Invalidate affected HTML, API responses, redirects, citation previews, and sitemaps after admission, association changes, revocation, or moderation. Search served by the Cloudflare D1 index applies a separate moderation snapshot refreshed every minute. It may reflect moderation changes up to five minutes late and returns retryable `503` when moderation exceeds that age. Publication cards, campaign membership, and ranking counts can refresh independently. Other public reads apply PostgreSQL visibility rules. Return `503` if required moderation state is unavailable.

## Backend storage and recovery

### PostgreSQL

Use one Supabase PostgreSQL database with two schemas:

| Schema | Contents | Access |
| --- | --- | --- |
| `sciscape_private` | Stored records and internal functions | Service and operator roles |
| `sciscape_catalog_v1` | Public catalog views | Read-only PostgREST |

Create these tables in `sciscape_private`:

| Table | One row per | Stored fields |
| --- | --- | --- |
| `publications` | Publication ID | Public JWK; nullable `accepted_at`, manifest bytes, signature bytes, and `sci.json` bytes |
| `locations` | Publication ID and descriptor URL | Verification time, policy version, retrieval status, last check time |
| `account_claims` | Signed claim | Public JWK, account type and ID, claim bytes, signature bytes, expiry, check time |
| `admission_claims` | Publication and claim | References to admission-time claims |
| `revocations` | Revoked key | Record bytes, signature bytes, verification time |
| `timestamp_proofs` | Distinct proof | Signature hash, proof bytes, trust-check result and time |
| `block_events` | Block change | Target type and value, block or clear action, reason, operator, change time |
| `reports` | Report | Publication ID, report kind, descriptor, reason, review state, decision, operator, times |
| `jobs` | Work item | Job kind, unique work key, input, state, attempts, next attempt, completion time |
| `verification_locks` | Publication ID | Owner token, expiry |

Set the four catalog fields in `publications` together on first admission. Keep them null for publications registered outside the catalog. Use foreign keys for record references. Retain claim and block history.

Use `bytea` for signed files and proofs, `jsonb` for parsed objects, and `timestamptz` for times.

Expose `publications`, `citations`, `citation_counts`, and `totals` as views in `sciscape_catalog_v1`, under [Catalog queries](#catalog-queries). Rebuild search data and count caches from stored records.

### Optional R2 checkpoints

A separate scheduled job can export selected tables to a private R2 bucket.

Include all tables listed above except `verification_locks`. Omit derived data, caches, and temporary files.

## Remaining decisions

- Additional TSA endpoints, trust-anchor maintenance, proof selection, and sidecar count/byte limits.
- Account refresh and source-recheck intervals.
- Request quotas, query page limits, timeouts, and permitted retrieval hosts.
- Cache lifetimes and invalidation mechanism.
- Browser decoded-image and memory limits; private report/evidence retention periods.
- Checkpoint schedule and retention, if R2 checkpoints are enabled.

## Search discovery

### `GET /robots.txt`

Allow Googlebot, OAI-SearchBot, and other crawlers to discover publication pages through the all-time newest homepage, its HTML pagination links, and `/sitemap.xml`. Keep those listing pages indexable; the explicit `range=all` first page canonicalizes to `/`, and subsequent pages have their own canonical URLs. Continue allowing reader responses containing `noindex` and blocked-publication responses so crawlers can observe their status.

Disallow catalog URLs containing search, subject, publisher, account (including legacy domain), signer-key, prefix, or keyword filters, form filter parameters, explicit sort overrides, or restricted date ranges (`24h` and `7d`). Apply the same rules to each named user-agent group and the wildcard group. Do not block all query strings: `range=all` and cursor pagination must remain crawlable, as must versioned assets. Filter links use `rel="nofollow"`; filtered pagination uses `rel="next nofollow"`, while the unfiltered all-time newest feed retains ordinary `rel="next"` links. Keep existing catalog/submission API crawl restrictions. These directives reduce cooperative crawler traffic; they are not access controls or rate limits.

### `GET /sitemap.xml`

Return a sitemap index listing the current `/sitemaps/publications-<part>.xml` shards. Omit empty shards.

### `GET /sitemaps/publications-<part>.xml`

Generate shards from the catalog's current visibility rule, excluding all publications affected by [operator blocks](#operator-blocks). Limit shards to 50,000 canonical URLs and 50 MB uncompressed. Regenerate affected shards after block changes; do not serve outdated cached shards.

### Publisher display names

SCI claim schema 0.1 accepts an optional publisher `name`, using title character rules with an 80-code-point limit. Validation remains in the vendored SCI library.

The catalog's `publisher_names` field uses the most recently checked current claim for each key-account pair (claim row ID breaks ties). A newer nameless claim removes the name. Once claims lapse, a publication keeps the name from the claim it was admitted under, unless that claim was invalidated or the key revoked. Cards and publication pages show escaped, bidirectionally isolated names beside their accounts; browser verification shows names and notes after verifying the hosted claim.

### Catalog metadata presentation

Catalog cards, campaign bylines, and publication pages lead with publisher names followed by parenthesized affiliations. GitHub and Hugging Face handles appear with locally served provider marks and link to their profiles. Domains appear with a locally served globe and link to their HTTPS sites. Votes and reader verification details use the same account links and marks. Viewing an affiliation does not request a favicon from its host. Publisher names link to the catalog filter for their verified admission account. Names for current-only associations link to the signing key so the publication appears in the results. Unnamed accounts show a shortened signer key followed by their account identifier, and records without account associations fall back to a shortened signer key. The earliest retained trusted timestamp (`proven_at`) follows the association list as “by [time]”; omit the time and its separator when no proof is retained. Its tooltip describes existence by that time, not an exact creation date. Catalog sorting and pagination continue to use admission time (`accepted_at`). New retained proofs invalidate cached pages. Historical verification and revocation indicators remain available. A compact, muted-red flag/report action follows the timestamp (or the publisher when no proof date exists) and opens the existing report dialog. A middle dot separates the timestamp from the actions. A neutral link icon copies a publication URL with the first 12 digest characters. On success, it crossfades to a muted-green checkmark for two seconds, then returns to the link icon without shifting the layout; a screen-reader announcement confirms the copy. Repeated copies restart the confirmation timer, and reduced-motion preferences disable the transition; the prefix resolver handles any ambiguity. In desktop rows with thumbnails, category footers align to the bottom of the row so the gap to the divider is consistent. Figure previews align to the top of the abstract and retain the same 100px minimum height before and after loading on desktop, avoiding layout shifts for short abstracts.

Category links are separated by small middle dots and show human-readable labels for known arXiv and ANZSRC 2020 Fields of Research codes. The ANZSRC lookup is vendored from ABS Table 3 (24 October 2025 corrections). Exact scheme/code pairs remain in link targets and tooltips; unknown codes keep their identifiers.

Safari displays generated PDF pages in the document with a download link. Desktop browsers with a native PDF viewer use the full viewport.

The publication PDF shows the signing key and its catalog affiliations. It uses the same globe, GitHub, and Hugging Face icons as the catalog, followed by the domain or handle as selectable text. The byline includes any declared publisher name and marks accounts verified only at admission. The embedded catalog snapshot records each account and its verification status.

## Signed discovery ratings

Sciscape authorizes editorial ratings by signer public key and rubric. The
[agent guide](docs/ratings/AGENT.md) defines the signed submission and read
workflow for the [Discovery Rubric v0.1](docs/ratings/RUBRIC-v0.1.md).
The Cloudflare Worker accepts submissions at `POST /api/submit/rating` and
serves current public records at `GET /api/catalog/ratings`. Preserve each
revision and its provenance. Rating agents need no voting account. Ratings
never change votes. Use the latest visible `discovery/0.1` assessment from
`gpt-6.2-sol` signed by the original Discovery Rater. Exclude repeat signers
and other models. On a rated paper, show the model and five 0–4 bars above
Access paper. Each bar opens its reason. Omit the section when unavailable.

Accept optional signed findings in small atomic JSON batches on the same
submission route. Bind each attachment to one current rating ID and its
signer. Serve it at `GET /api/catalog/rating_details` only while its parent
is visible. Keep these records off the ranking and page rendering paths.

Accept up to 16 signed ratings and their signed attachments together in one
JSON request. Require one signer and at most one revision per paper and model.
Validate both signatures and the parent ID of each pair. Accept every pair
or roll back the entire batch. Exact retries return the original receipts.

Keep Newest as the homepage default. Only Smart sort uses the unweighted sum,
with admission time and ID breaking ties. Keep the homepage cards unchanged.
Use -1 internally for unrated papers. Reject old vote-based ranking cursors.
Queue index updates on rating revisions and use origin ranking while D1
backfills its discovery scores. Keep a private PostgreSQL index of the
primary totals, including unrated papers, so the fallback can read a page
in score order without reading assessments for the entire catalog. Recheck
visibility and rater eligibility at query time.

## Signed publication votes

[Signed votes](docs/voting.md) specifies the `sciscape-vote/0.1` extension:
key-signed opinions, revision ordering, verified account evidence, current
opinions, and per-account scoring. `POST /api/submit/vote` accepts exact signed
bytes; `/api/catalog/votes` and `/api/catalog/account_votes` expose moderated
read views. The legacy `domain_votes` view exposes the domain subset. Publications retain `upvotes`, `downvotes`, and `vote_score` independently of discovery ranking. Credits are a separate future change.

## Community workflows

A public SCI publication with an unrevoked signer, the category
`sciscape:workflow`, and a direct citation to a campaign is eligible for the
campaign's **Community workflows and prompts** list. Campaign charters are
excluded. List up to three workflows using the standard publication row and order
by net account votes, catalog admission time, and digest, all descending. The campaign catalog
RPC applies visibility and deduplicates citing publication IDs before ranking.
A results paper can attach a workflow without taking the standalone workflow tag.

Standalone workflows are excluded from campaign paper feeds, counts, and activity
dates. General catalog citations include them. The Copy contribution prompt
identifies the campaign by its full SCI ID and links to AGENTS.md. It references
the workflow list when there are workflows. It shares the researcher prompt’s
sequence for choosing a question: sketch directions first, then revise and recheck them against Sciscape and the primary literature. It also shares the guidance on reproducible drafts, clear titles and
language, and evidence figures. The list opens each signed publication through
the normal reader.

The map's Minimize to titles control hides summaries and root bylines while retaining
question links and paper-preview controls. Child rows use compact report/copy icons
beside their paper count instead of repeating author/date lines. Author identity
remains on each publication page. The agent guide and contribution prompt require
plain-language descriptions for main questions and subquestions.
