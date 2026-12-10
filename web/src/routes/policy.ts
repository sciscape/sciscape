/** `GET /api/policy`: Sciscape admission policy (SCI protocol §6.9). */
import { BRAND, html } from '../html/html.ts';
import { PROTOCOL_URL, page } from '../html/layout.ts';
import { MAX_SUBMIT_BODY_BYTES } from '../supabase.ts';

export const POLICY_VERSION = '2026-12-10';

export function policyPage(origin: string, assetVersion: string): string {
  return page({
    title: 'Admission policy · sciscape',
    description: 'sciscape admission requirements, quotas, source restrictions, and timestamp trust policy.',
    canonical: `${origin}/api/policy`,
    page: 'docs',
    assetVersion,
    body: html`<article id="content" class="docs">
<h1>Admission policy</h1>
<p>Policy version ${POLICY_VERSION}. Implements <a href="${PROTOCOL_URL}">SCI protocol 0.1</a>. See the <a href="/api/docs">API reference</a> for endpoints and request formats.</p>

<section id="admission">
<h2>Publication admission</h2>
<p>${BRAND} accepts <a href="${PROTOCOL_URL}#21-baseline-publications">baseline publications</a> under the approved SCI baseline license. SCI protocol §2.1 baseline limits apply; no smaller per-publication limits are imposed. Submitters do not need an authenticated identity.</p>
<p>Each new descriptor undergoes complete bundle checks (SCI protocol §6.4), using that descriptor’s routes and the requested publication ID. Account hints are verified under §6.6; verified associations already known for the signing key are reused.</p>
<h3>Searchable catalog</h3>
<p>A verified GitHub or Hugging Face account qualifies for catalog admission and voting. Host the signed claim in the GitHub profile or .github repository, or the Hugging Face README Space, using the <a href="${PROTOCOL_URL}#523-github-method">SCI claim paths</a>. Use a lowercase GitHub login or the exact account spelling returned by the Hugging Face Hub. Sciscape confirms that the claim repository belongs to that account. A domain also qualifies when <code>account.id</code> equals its registrable domain: one label above the public suffix. Only the ICANN section of the <a href="https://publicsuffix.org/list/public_suffix_list.dat">Public Suffix List</a> is used; the PRIVATE section is ignored. For domain claims, only same-path HTTPS redirects between the apex and www are allowed. A publication timestamped before claim expiry can qualify under that claim.</p>
<p>A verified domain claim at <code>sci.&lt;name&gt;.chatgpt.site</code> qualifies for catalog admission when a verified archive descriptor is served on that exact host. The claim files must respond directly over public HTTPS. This association applies to publication admission. Voting eligibility uses the rules above.</p>
<p>Each eligible account can contribute one point in either direction per publication. One person can control multiple accounts, including free accounts on both providers.</p>
<ul>
<li>Without a qualifying association, verified locations are registered for ID lookup and reader access, but the publication does not enter the searchable catalog. The response has status <code>locations_recorded</code> and reason <code>no_qualifying_association</code>. Resubmit after establishing a qualifying association.</li>
<li>A revoked signing key permits location registration but prevents new catalog admission (SCI protocol §5.3). The response has status <code>locations_recorded</code> and reason <code>revoked_key</code>.</li>
</ul>
<p>Admission-time association evidence is retained; later claim expiry does not remove catalog entries. <code>accepted_at</code> is set once from the service clock at first catalog admission.</p>
</section>

<section id="moderation">
<h2>Moderation</h2>
<p>Operators may block a publication, key, account, domain pattern, source, source host, or requester. A pattern such as <code>*.example.org</code> matches every subdomain depth, excluding <code>example.org</code> itself.</p>
<p>Blocked publication pages return HTTP <code>410</code>; source lookup returns no descriptors. Blocked publications are excluded from catalog views, search, citation counts, rankings, and sitemaps. Summary totals refresh periodically and may take a few minutes to reflect these changes. Revocation lookup is not suppressed.</p>
<p>Associations are based on retained verified history. Unsigned hints never create associations or signer blocks. Blocks remain distinct from key revocation: claim expiry, removal, or revocation never clears a block.</p>
</section>

<section id="quotas">
<h2>Quotas</h2>
<ul>
<li>Publication submissions: 1 per client IP per second, enforced before verification.</li>
<li>Reports: 1 per client IP per 10 seconds.</li>
<li>Verification: 1 concurrent verifier per publication, with a 180-second lock. A busy verifier returns HTTP <code>429</code>.</li>
<li>Maximum request body: ${MAX_SUBMIT_BODY_BYTES} bytes.</li>
<li>Catalog responses: at most 1,000 rows, with <a href="/api/docs">keyset pagination</a>.</li>
</ul>
<p>Client IPs come from Cloudflare’s <code>CF-Connecting-IP</code> header. Caller-supplied forwarding headers are ignored.</p>
</section>

<section id="sources">
<h2>Sources</h2>
<p>Descriptors must use HTTPS. Private, loopback, link-local, and metadata-service destinations are refused, including after redirects and DNS rebinding. Service credentials are never sent to external hosts.</p>
<p>Operators may block exact descriptor URLs and source hosts, including wildcard host patterns. Sources known to serve missing or invalid content are omitted from lookup; source loss does not remove catalog entries.</p>
<p>Mirror-failure reports schedule a server recheck. A report alone never disables a location.</p>
</section>

<section id="timestamps">
<h2>Timestamps and trust</h2>
<p>Timestamp acquisition runs as a durable job after catalog admission (SCI protocol §6.5). Failures never block or reverse admission.</p>
<ul>
<li>Acquisition uses <a href="https://open-tsa.eu/docs/tsr-endpoint/">Open TSA</a> at a minimum interval of 1,000 ms.</li>
<li>Trust anchors: <a href="https://open-tsa.eu/certs/tsa-root.crt">Open TSA timestamping CA</a> (with its <a href="https://open-tsa.eu/certs/intermediate.crt">issuing intermediate</a>) and the <a href="https://freetsa.org/files/cacert.pem">FreeTSA CA certificate</a>.</li>
<li>Every retained proof passes SCI protocol §6.8 under this trust policy.</li>
<li>At most 4 proofs are retained per signature.</li>
<li>Retries use exponential backoff from 30 seconds, capped at 6 hours, up to 20 attempts.</li>
</ul>
<p><code>${origin}/api/submit/timestamp</code> accepts proofs for admitted publications only.</p>
</section>

<section id="retention">
<h2>What sciscape stores</h2>
<p>For every registered publication: ID, signer key, descriptors, check times, policy version, and status. For catalog entries, ${BRAND} also stores the manifest, signature, <code>sci.json</code>, admission claims, and timestamp proofs.</p>
<p>${BRAND} does not store publication bundles, README copies, or other publication files.</p>
</section>
</article>`,
  });
}
