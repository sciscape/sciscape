/** `GET /api/docs`: human-readable API reference. */
import { BRAND, html, type SafeHtml } from '../html/html.ts';
import { CLI_URL, PROTOCOL_URL, page } from '../html/layout.ts';

interface RouteDoc {
  method: string;
  path: string;
  summary: string;
  details: SafeHtml;
}

function routeDocs(origin: string): RouteDoc[] {
  const id = '<id>';
  return [
    {
      method: 'GET',
      path: '/.well-known/sci/index.json',
      summary: 'Index descriptor (SCI protocol §8.1) with sciscape extensions.',
      details: html`<p>Fields from <code>api_schema</code> onward are ${BRAND} extensions. Templates use the protocol’s <code>{id}</code> expansion.</p>`,
    },
    {
      method: 'GET',
      path: '/api/policy',
      summary: 'Admission policy, quotas, source restrictions, proof limits, and timestamp trust policy (HTML).',
      details: html``,
    },
    {
      method: 'GET',
      path: '/api/protocol',
      summary: 'SCI protocol used by this sciscape release.',
      details: html`<p>Rendered HTML of the protocol bundled at the same commit as ${BRAND}’s vendored SCI library, with a link to that revision on GitHub. The document updates when the library pin changes.</p>`,
    },
    {
      method: 'GET',
      path: '/api/publications/{id}/sources',
      summary: 'Publication lookup (SCI protocol §8.1.1), including registered publications outside the catalog.',
      details: html`<pre><code>GET ${origin}/api/publications/${id}/sources
200 {"descriptors":["https://archive.example/.well-known/sci/archive.json"]}</code></pre>
<p><code>{"descriptors":[]}</code> means no known permitted source (unknown, blocked, or no working location). <code>400 invalid_id</code> for malformed IDs; <code>503</code> if the database is unavailable.</p>`,
    },
    {
      method: 'GET',
      path: '/api/keys/{x}/revocation/{file}',
      summary: 'Revocation lookup (SCI protocol §8.1.2). Not affected by moderation blocks.',
      details: html`<p><code>file</code> is <code>revocation.json</code> (served as <code>application/json</code>), <code>revocation.json.sig</code>, or <code>revocation.json.sig.tsr</code> (<code>application/octet-stream</code>). <code>404</code> proves nothing about revocation.</p>`,
    },
    {
      method: 'GET',
      path: '/api/publications/{id}/timestamps',
      summary: 'Retained timestamp proofs (SCI protocol §8.1.3) as one timestamp file, application/octet-stream.',
      details: html`<p><code>404</code> when no proof is retained or the publication is not a public catalog entry. Verify proofs under SCI protocol §6.8.</p>`,
    },
    {
      method: 'POST',
      path: '/api/submit/publication',
      summary: 'Publication submission (SCI protocol §8.1.4). No account login.',
      details: html`<pre><code>POST ${origin}/api/submit/publication
Content-Type: application/json

{"id":"${id}","descriptors":["https://raw.githubusercontent.com/OWNER/REPO/main/sci/archive.json"],
 "account":{"type":"domain","id":"lab.example"}}</code></pre>
<p>Success: <code>201</code> (new catalog admission) or <code>200</code> with <code>id</code>, <code>status</code> (<code>accepted</code> or <code>locations_recorded</code>), <code>publication_url</code>, <code>accepted_at</code> (null outside the catalog), and for <code>locations_recorded</code> a <code>reason</code> (<code>no_qualifying_association</code>, <code>revoked_key</code>) and <code>message</code>.</p>
<p>Errors: <code>403 policy_refused</code> (with <code>reason</code>), <code>403 not_baseline</code>, <code>409</code>, <code>413</code>, <code>422</code> (failed checks; <code>unsupported_schema</code> distinct), <code>429</code> with <code>Retry-After</code> (rate limit or busy verifier), <code>503</code> (retryable).</p>`,
    },
    {
      method: 'POST',
      path: '/api/submit/key_revocation',
      summary: 'Key revocation (multipart parts revocation.json, revocation.json.sig, optional revocation.json.sig.tsr).',
      details: html`<p>Verified under SCI protocol §6.7, including for unknown or blocked keys. <code>200</code> with <code>x</code> and <code>status: "revoked"</code>; repeats return the same state. Timestamp results are reported separately.</p>`,
    },
    {
      method: 'POST',
      path: '/api/submit/timestamp',
      summary: 'Timestamp proof submission (multipart parts id and manifest.json.sig.tsr) for admitted publications.',
      details: html`<p><code>200</code> with <code>id</code>, <code>retained_count</code>, and per-value results; <code>404</code> if the publication is not admitted.</p>`,
    },
    {
      method: 'POST',
      path: '/api/submit/vote',
      summary: 'Submit a signed upvote, downvote, or withdrawal (sciscape extension).',
      details: html`<div id="voting"><p>Multipart parts: <code>vote.json</code>, raw 64-byte <code>vote.json.sig</code>, optional unsigned <code>account.json</code> discovery hint.</p>
<pre><code>{"schema":"sciscape-vote/0.1","public_key":{"kty":"OKP","crv":"Ed25519","x":"&lt;key&gt;"},
 "target":"sci:sha256:&lt;digest&gt;","value":1,"revision":1,
 "reason":"Optional explanation","review":"sci:sha256:&lt;review digest&gt;"}</code></pre>
<p>Sign the exact JSON bytes with your existing SCI key. There is no domain in the signed record. Optional <code>account.json</code>: <code>{"type":"github","id":"octolab"}</code>. The key needs a current verified claim for a registrable domain, GitHub account, or Hugging Face account; the target must be in the catalog.</p>
<p><code>value</code>: 1 upvote, -1 downvote, 0 withdrawal. Required <code>revision</code>: integer 1–2147483647, increasing per key and paper. Identical current retries recheck account evidence and return 200 with the same vote ID and revision; new revisions return 201; conflicting or older revisions return 409. Withdrawals retain their revision to prevent replay and need no renewed account claim. Keep signed bytes to retry a lost response unchanged.</p>
<p>The optional reason is nonblank and at most 1,000 code points; the optional review is a reference to a separately published SCI review. Maximum JSON size: 16 KiB. All fields are covered by the signature.</p>
<p>Each eligible account (type and ID) contributes the sign of the sum of its keys’ current votes. Same-key and same-account self-votes (except accounts on the published author-vote list), revoked keys, invalidated claims, and moderated content are excluded from scores. Claim expiry alone preserves historical acceptance. A key can contribute through each account verified for that vote. Credits are not part of voting.</p>
<p>Use the companion CLI: <code>sci vote sha256:&lt;digest&gt; --up --to ${origin} --account domain reviewer.example</code>, optionally with <code>--reason</code> and <code>--review</code>. Use <code>--down</code> or <code>--withdraw</code> to change your opinion. To recheck account evidence, resubmit the same opinion or use <code>sci vote --submit DIR --to ${origin}</code> with its saved signed files; no new revision or refresh flag is required. GitHub and Hugging Face hints require a CLI version that supports those account types for voting.</p>
<p>Read and independently verify current opinions at <code>/api/catalog/votes?publication_id=eq.&lt;digest&gt;&amp;order=key_x.asc&amp;limit=20</code>; next page: <code>key_x=gt.&lt;last-key&gt;</code>. Rows include exact <code>record_base64</code> and <code>signature_base64</code>, revision, reason, review reference, revoked status, and <code>eligible_accounts</code> (objects with <code>type</code> and <code>id</code>). Per-account contributions expose <code>publication_id, account_type, account_id, value</code> at <code>/api/catalog/account_votes</code>. The domain subset remains available in <code>eligible_domains</code> and at <code>/api/catalog/domain_votes?publication_id=eq.&lt;digest&gt;</code>.</p></div>`,
    },
    {
      method: 'POST',
      path: '/api/submit/report',
      summary: 'Mirror-failure or content report (JSON).',
      details: html`<div id="reporting"><pre><code>{"id":"${id}","kind":"mirror_failure","descriptor":"https://archive.example/.well-known/sci/archive.json","reason":"fetch_failed"}
{"id":"${id}","kind":"content","reason":"Free-text reason, at most 2,000 characters"}</code></pre>
<p><code>202</code> with <code>report_id</code>. Mirror reasons match <code>^[a-z][a-z0-9_]{0,63}$</code> and the descriptor must be registered for the ID.</p></div>`,
    },
    {
      method: 'GET',
      path: '/api/search',
      summary: 'JSON catalog search with optional scientific field or campaign branch scoping.',
      details: html`<pre><code>GET ${origin}/api/search?campaign=neuroscience&amp;q=neural+decoding
GET ${origin}/api/search?campaign=neuroscience&amp;contributions_only=1
GET ${origin}/api/search?campaign=${id}&amp;q=motion+censoring</code></pre>
<p><code>campaign</code> accepts a field slug (such as <code>neuroscience</code> or <code>physics</code>) or a full 64-character campaign digest. Field search returns the deduplicated union of subject-mapped papers and direct citations to campaigns placed in the field by signed tags, inheritance, or editorial decisions, including their editor-linked equivalents, with <code>match_reasons</code> for each result. Pass <code>contributions_only=1</code> to include only papers citing campaign charters. Compose with <code>q</code>, <code>tag</code>, <code>scheme</code>/<code>code</code>, <code>account</code>, <code>publisher</code>, <code>range</code>, <code>sort</code>, and <code>cursor</code>. Set <code>limit</code> to 1–20 to choose a page size. The default is 20. To continue, add <code>next_cursor</code> as the <code>cursor</code> parameter to the same query. Returns <code>404</code> for unknown scopes and <code>422 scope_too_large</code> if a scope exceeds the reachable charter limit.</p>`,
    },
    {
      method: 'GET',
      path: '/api/campaigns · /api/campaigns/{id}',
      summary: 'Discover scientific fields, top-level campaigns, canonical IDs, equivalents, and paginated child branches.',
      details: html`<pre><code>GET ${origin}/api/campaigns
GET ${origin}/api/campaigns?field=neuroscience
GET ${origin}/api/campaigns/${id}</code></pre>
<p><code>/api/campaigns</code> lists configured fields with their slugs, subject mappings, campaign counts, and scoped search URLs. <code>/api/campaigns/{id}</code> returns the canonical digest, editor-linked equivalents, supersession links, field placements, effective parents, and paginated child campaigns.</p>
<p>The legacy <code>approved_campaign_count</code> and <code>search_approved</code> fields describe editorial placement. Field search includes all effective placements.</p>`,
    },
    {
      method: 'GET',
      path: '/api/catalog/{publications|citations|citation_counts|totals|votes|account_votes|domain_votes}',
      summary: 'Read-only PostgREST views of schema sciscape_catalog_v1 (GET, HEAD, and CORS preflight only).',
      details: html`<p>The gateway forces <code>Accept-Profile: sciscape_catalog_v1</code> and needs no key. PostgREST query syntax, <code>Content-Range</code>, and native errors are preserved; other methods return <code>405</code>.</p>
<pre><code>GET /api/catalog/publications?id=eq.${id}&amp;select=id,title,abstract,public_key
GET /api/catalog/publications?search_text=plfts(simple).neural%20decoding&amp;order=accepted_at.desc,id.desc&amp;limit=20
GET /api/catalog/publications?admission_accounts=cs.[{"type":"domain","id":"lab.example"}]&amp;order=accepted_at.desc,id.desc&amp;limit=20
GET /api/catalog/publications?categories=cs.[{"scheme":"arxiv","code":"cs.LG"}]&amp;limit=20
GET /api/catalog/publications?public_key-&gt;&gt;x=eq.&lt;x&gt;&amp;limit=20
GET /api/catalog/publications?or=(accepted_at.lt.&lt;time&gt;,and(accepted_at.eq.&lt;time&gt;,id.lt.&lt;id&gt;))&amp;order=accepted_at.desc,id.desc&amp;limit=20
GET /api/catalog/citations?source_id=eq.${id}&amp;order=position.asc&amp;limit=100
GET /api/catalog/citations?target_key=eq.sci:sha256:${id}&amp;order=source_id.asc,position.asc&amp;limit=100
GET /api/catalog/citation_counts?target_key=eq.sci:sha256:${id}
GET /api/catalog/totals</code></pre>
<p><code>publications</code> fields: <code>id, public_key, title, abstract, categories, keywords, display, accepted_at, proven_at, admission_accounts, current_accounts, publisher_names, association_checked_at, revoked, descriptors, source_status, search_text, has_campaign_parent, campaign_activity_at, citing_papers, citing_publications, citing_publications_24h, citing_publications_48h, citing_publications_7d, upvotes, downvotes, vote_score</code>. <code>has_campaign_parent</code> indicates a direct citation to a public campaign with an unrevoked key. <code>campaign_activity_at</code> is the latest admission time of the publication itself or a public publication that directly cites it, other than campaign charters and standalone workflows. <code>citing_papers</code> counts distinct public citing publications other than campaign charters and standalone workflows. <code>proven_at</code> is the earliest trusted RFC 3161 timestamp retained for the publication signature, or null when none is retained; <code>accepted_at</code> remains catalog admission time. Sort by net account votes with <code>order=vote_score.desc,accepted_at.desc,id.desc</code>. The <code>/?sort=voted</code> page (Top voted) ranks papers by net account votes; <code>/?sort=rated</code> (Smart sort) ranks them by the sum of their five GPT-6.2 Sol discovery scores. Sort by citations with <code>order=citing_publications.desc,accepted_at.desc,id.desc</code>. <code>citations</code>: <code>source_id, position, target, relations, reason, target_key</code>. <code>citation_counts</code>: <code>target_key, count, refreshed_at</code>. <code>totals</code>: <code>publications, citations, updated_at</code>.</p>`,
    },
    {
      method: 'GET',
      path: '/p/{id}/README.md · /p/{id}/sci.json · /p/{id}/files/{path}',
      summary: 'Full manuscript and supporting files without JavaScript',
      details: html`<p>Read the complete signed Markdown at <code>/p/{id}/README.md</code>, metadata and references at <code>/p/{id}/sci.json</code>, and linked proof/code/data files under <code>/p/{id}/files/</code>. Short publication IDs redirect to full IDs. Files are retrieved from registered archives and checked against the signature and file hashes; this does not verify the scientific claims. Supports GET, HEAD, and OPTIONS. Files larger than 16 MiB require the SCI reader or original archive. Returns 404 for missing files or non-catalog records, 410 for blocked publications, 413 for oversized files, and 503 if a verified source is unavailable.</p>`,
    },
    {
      method: 'GET',
      path: '/p/{id} · /p/{prefix} · /reader?sha={id}[&archive={url}…]',
      summary: 'Publication pages, prefix resolution, and the browser reader.',
      details: html`<p><code>/p/{id}</code>: <code>200</code> catalog page, <code>302</code> to the reader for registered publications outside the catalog, <code>404</code> unknown, <code>410</code> blocked, <code>503</code> unavailable. <code>/p/{prefix}</code> takes 12–63 lowercase hex characters. <code>/reader</code> accepts only <code>sha</code> and repeated HTTPS <code>archive</code> parameters.</p>`,
    },
  ];
}

export function docsPage(origin: string, assetVersion: string): string {
  const routes = routeDocs(origin);
  return page({
    title: 'API · sciscape',
    description: 'sciscape API routes, parameters, examples, and response contracts.',
    canonical: `${origin}/api/docs`,
    page: 'docs',
    assetVersion,
    heading: html`<a class="header-title" href="/">Publications</a>`,
    body: html`<article id="content" class="docs">
<h1>sciscape API</h1>
<p>${BRAND} implements the <a href="${PROTOCOL_URL}">SCI protocol 0.1</a> index interface plus a read-only catalog. Use the <a href="${CLI_URL}"><code>sci</code> CLI</a> for publishing, submission, and verification. Policy: <a href="/api/policy"><code>/api/policy</code></a>.</p>
<h2>Shared behavior</h2>
<ul>
<li>All public API responses, including errors and preflight responses, send <code>Access-Control-Allow-Origin: *</code> and expose <code>Content-Range</code>, <code>Range-Unit</code>, <code>Retry-After</code>, and <code>Location</code>.</li>
<li>Errors use <code>{"error":{"code":"policy_refused","message":"…","retryable":false}}</code>, except catalog routes, which keep PostgREST’s native error contract.</li>
<li>Status codes: 400 malformed request; 403 policy refusal (including <code>not_baseline</code>); 404 absent record or proof; 409 conflicting state; 413 request or sidecar limit; 422 failed protocol, signature, or content check; 429 rate limit or busy verifier (with <code>Retry-After</code>); 503 temporary failure; 504 catalog query exceeded the database statement timeout (<code>code</code> <code>57014</code>, with <code>Retry-After</code> and a <code>hint</code>: narrow the filter, select fewer columns, or lower the limit).</li>
<li>Identifiers are bare 64-character lowercase hex digests; keys are canonical JWK <code>x</code> values; accounts are <code>{"type","id"}</code> objects.</li>
<li>Custom writes follow SCI protocol §7 JSON rules and reject unknown fields and duplicate multipart parts.</li>
</ul>
<h2>Routes</h2>
${routes.map(
  (r) =>
    html`<section class="route"><h3><span class="method">${r.method}</span> <code>${r.path}</code></h3><p>${r.summary}</p>${r.details}</section>`,
)}
</article>`,
  });
}
