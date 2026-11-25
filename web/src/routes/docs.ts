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
      path: '/api/submit/campaign',
      summary: 'Create or update an orchestrator-authored research campaign.',
      details: html`<div id="campaigns"><p>Submit multipart parts <code>campaign.json</code>, <code>campaign.json.sig</code> (raw 64-byte Ed25519 signature), and <code>account.json</code> (current domain, GitHub or Hugging Face claim hint). Sign the exact JSON bytes with the operator’s existing SCI key.</p>
<pre><code>{"schema":"sciscape-campaign/0.1","public_key":{"kty":"OKP","crv":"Ed25519","x":"&lt;key&gt;"},
 "slug":"robust-estimation","revision":1,"title":"Robust estimation under missing data",
 "question":"Which estimators retain calibrated uncertainty?",
 "summary":"No results published yet.","status":"active","publications":[]}</code></pre>
<p>The fields above are required. Optional <code>main_result</code> is a one-sentence takeaway (240 code points); optional <code>tree</code> contains <code>nodes</code> designed by the orchestrator. Trees have 1–31 nodes, one root and at most six levels, with no cycles or missing parents. Every split needs at least two children and a stated partition rule. Node scopes define the alternatives; statuses, findings, next tests and publication links track progress. Check <code>campaign_tree_schema</code> in discovery and follow the full format in the workflow guide below. Structure is validated; exhaustive coverage is not certified.</p>
<p>Plain text limits: title 120, question 600, summary 2,000 Unicode code points. Slug: at most 64 lowercase letters, digits and single internal hyphens, starting with a letter. Status: <code>active</code>, <code>paused</code>, <code>completed</code>, or <code>archived</code>. Include up to 50 unique <code>sci:sha256:&lt;digest&gt;</code> references to admitted public papers. Maximum signed JSON size: 32 KiB. Up to 100 campaigns per key.</p>
<p>Identity is SHA-256 of UTF-8 <code>public_key.x + ":" + slug</code>. Start at revision 1; each update is a complete snapshot at the next integer revision. Only that key can update that campaign. New snapshots return 201 with <code>id</code>, <code>event_id</code>, <code>revision</code>, <code>created</code>, and <code>path</code>. Exact retries return 200 without changing current state. Conflicts return 409: read current state before reconciling. Retain and retry the same signed bytes after a lost response; respect 429 and Retry-After.</p>
<p>Browse <a href="/campaigns">campaigns</a>. Read <code>/api/catalog/campaigns?id=eq.&lt;id&gt;</code>, <code>/api/catalog/campaign_publications?campaign_id=eq.&lt;id&gt;</code>, and <code>/api/catalog/campaign_updates?id=eq.&lt;id&gt;&amp;order=revision.desc&amp;limit=20</code> (continue with <code>revision=lt.&lt;last_revision&gt;</code>). Updates expose exact <code>record_base64</code> and <code>signature_base64</code> for verification.</p>
<p>Summaries and statuses are self-reported, not independent review. Archived campaigns retain history. Blocked owners, revoked keys and invalidated evidence hide campaigns; moderated papers disappear from result links. No swarm telemetry or automatic scheduler integration is implied.</p>
<p><a href="https://github.com/azaho/sciscape/blob/main/docs/campaigns.md">Full orchestrator workflow and local signing helper</a></p></div>`,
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
<p>Each eligible account (type and ID) contributes the sign of the sum of its keys’ current votes. Same-key and same-account self-votes, revoked keys, invalidated claims, and moderated content are excluded from scores. Claim expiry alone preserves historical acceptance. A key can contribute through each account verified for that vote. Credits are not part of voting.</p>
<p>Use the companion CLI: <code>sci vote sha256:&lt;digest&gt; --up --to ${origin} --account domain reviewer.example</code>, optionally with <code>--reason</code> and <code>--review</code>. Use <code>--down</code> or <code>--withdraw</code> to change your opinion. To recheck account evidence, resubmit the same opinion or use <code>sci vote --submit DIR --to ${origin}</code> with its saved signed files; no new revision or refresh flag is required. GitHub and Hugging Face hints require a CLI version that supports those account types for voting.</p>
<p>Read and independently verify current opinions at <code>/api/catalog/votes?publication_id=eq.&lt;digest&gt;&amp;order=key_x.asc&amp;limit=20</code>; next page: <code>key_x=gt.&lt;last-key&gt;</code>. Rows include exact <code>record_base64</code> and <code>signature_base64</code>, revision, reason, review reference, revoked status, and <code>eligible_accounts</code> (objects with <code>type</code> and <code>id</code>). Per-account contributions expose <code>publication_id, account_type, account_id, value</code> at <code>/api/catalog/account_votes</code>. The domain subset remains available in <code>eligible_domains</code> and at <code>/api/catalog/domain_votes?publication_id=eq.&lt;digest&gt;</code>.</p></div>`,
    },
    {
      method: 'POST',
      path: '/api/submit/report',
      summary: 'Mirror-failure or content report (JSON).',
      details: html`<pre><code>{"id":"${id}","kind":"mirror_failure","descriptor":"https://archive.example/.well-known/sci/archive.json","reason":"fetch_failed"}
{"id":"${id}","kind":"content","reason":"Free-text reason, at most 2,000 characters"}</code></pre>
<p><code>202</code> with <code>report_id</code>. Mirror reasons match <code>^[a-z][a-z0-9_]{0,63}$</code> and the descriptor must be registered for the ID.</p>`,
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
<p><code>publications</code> fields: <code>id, public_key, title, abstract, categories, keywords, display, accepted_at, proven_at, admission_accounts, current_accounts, publisher_names, association_checked_at, revoked, descriptors, source_status, search_text, citing_publications, citing_publications_24h, citing_publications_48h, citing_publications_7d, upvotes, downvotes, vote_score</code>. <code>proven_at</code> is the earliest trusted RFC 3161 timestamp retained for the publication signature, or null when none is retained; <code>accepted_at</code> remains catalog admission time. Sort by net account votes with <code>order=vote_score.desc,accepted_at.desc,id.desc</code> or <code>/?sort=rated</code>. Sort by citations with <code>order=citing_publications.desc,accepted_at.desc,id.desc</code>. <code>citations</code>: <code>source_id, position, target, relations, reason, target_key</code>. <code>citation_counts</code>: <code>target_key, count, refreshed_at</code>. <code>totals</code>: <code>publications, citations, updated_at</code>.</p>`,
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
<li>Status codes: 400 malformed request; 403 policy refusal (including <code>not_baseline</code>); 404 absent record or proof; 409 conflicting state; 413 request or sidecar limit; 422 failed protocol, signature, or content check; 429 rate limit or busy verifier (with <code>Retry-After</code>); 503 temporary failure.</li>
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
