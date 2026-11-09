/** `GET /p/{id}` publication pages and `GET /p/{prefix}` prefix resolution. */
import { parseCitationTarget } from '@sci/core';
import { cached, cacheKey, cacheTag } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import {
  accountBadges,
  accountStatuses,
  asAccounts,
  asCategories,
  asStrings,
  categoryLinks,
  keyX,
  signerLink,
  statusLabel,
} from '../html/components.ts';
import { formatTime, html, isoTime, jsonLdScript, plural, type SafeHtml, truncate } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { htmlResponse, redirect } from '../http.ts';
import { categoryLabel } from '../shared/categories.ts';
import { citationLink, DIGEST_RE, PAGE_PREFIX_RE, publicationPath, readerPath, safeExternalUrl } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { unavailable } from './home.ts';

const INCOMING_PAGE = 50;
/** Non-catalog SCI citation targets whose state is resolved individually (subrequest budget). */
const MAX_TARGET_STATE_LOOKUPS = 25;
const PUBLICATION_COLUMNS =
  'id,public_key,title,abstract,categories,keywords,display,accepted_at,admission_accounts,current_accounts,publisher_names,association_checked_at,revoked,descriptors,source_status,citing_publications';

type PageState = 'catalog' | 'lookup_only' | 'unknown' | 'blocked';

function noindexHeaders(extra?: Record<string, string>): Record<string, string> {
  return { 'X-Robots-Tag': 'noindex', ...extra };
}

function message(config: Config, status: number, title: string, body: SafeHtml, cacheControl = 'no-store'): Response {
  const doc = messagePage({ title, heading: title, body, assetVersion: config.assetVersion });
  return htmlResponse(doc, { status, noindex: true, cacheControl });
}

async function pageState(sb: Supabase, id: string): Promise<PageState> {
  const result = await sb.rpc('publication_page_state', { id });
  const state = (result as { state?: unknown } | null)?.state;
  if (state === 'catalog' || state === 'lookup_only' || state === 'unknown' || state === 'blocked') return state;
  throw new UpstreamError('invalid publication_page_state');
}

export async function publicationRoute(
  url: URL,
  segment: string,
  config: Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (DIGEST_RE.test(segment)) return exactRoute(url, segment, config, deps, ctx);
  if (PAGE_PREFIX_RE.test(segment)) return prefixRoute(segment, config, deps);
  const hint = /^[0-9a-f]{1,11}$/.test(segment)
    ? html`<p>Prefixes need at least 12 hexadecimal characters. Shorter prefixes can be searched in the catalog: <a href="/?prefix=${segment}">/?prefix=${segment}</a>.</p>`
    : html`<p>Publication links use the full 64-character lowercase hexadecimal publication ID, or a prefix of 12–63 characters.</p>`;
  return message(config, 400, 'Invalid publication link', hint);
}

/** Incoming-citation continuation parameter `in_after=<source_id>.<position>`. */
function parseIncomingAfter(url: URL): { source: string; position: number } | null | 'invalid' {
  const values = url.searchParams.getAll('in_after');
  if (values.length === 0) return null;
  if (values.length > 1) return 'invalid';
  const m = /^([0-9a-f]{64})\.(0|[1-9][0-9]{0,3})$/.exec(values[0] ?? '');
  if (!m?.[1] || !m[2]) return 'invalid';
  return { source: m[1], position: Number(m[2]) };
}

async function exactRoute(url: URL, id: string, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const incomingAfter = parseIncomingAfter(url);
  if (incomingAfter === 'invalid') {
    return message(
      config,
      400,
      'Invalid request',
      html`<p>Invalid citation pagination parameter. <a href="${publicationPath(id)}">Open the publication</a>.</p>`,
    );
  }
  const sb = new Supabase(config, deps);
  let tag: string;
  let state: PageState;
  try {
    // Moderation state first: a cached page is only valid under the current cache versions.
    tag = await cacheTag(sb);
    state = await pageState(sb, id);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config, 'This publication');
    throw error;
  }
  switch (state) {
    case 'lookup_only':
      return redirect(readerPath(id), 302, noindexHeaders());
    case 'unknown':
      return message(
        config,
        404,
        'Publication not found',
        html`<p>Sciscape has no record of publication <code class="mono">${id}</code>.</p>
<p>If you have its archive descriptor or a local ZIP, you can verify and read it in the browser: <a href="${readerPath(id)}">open the reader</a>.</p>
<form class="archive-form" method="get" action="/reader"><input type="hidden" name="sha" value="${id}"><label for="archive">Archive domain, repository, or descriptor URL</label><input id="archive" name="archive" type="text" required placeholder="longshelf.azaho.org or https://github.com/owner/repo" spellcheck="false"><button type="submit">Read from archive</button></form>`,
      );
    case 'blocked':
      return message(config, 410, 'Publication unavailable', html`<p>This publication is not available on Sciscape.</p>`);
    case 'catalog':
      break;
  }
  const name = `p/${id}${incomingAfter ? `?in_after=${incomingAfter.source}.${incomingAfter.position}` : ''}`;
  return cached(deps, ctx, cacheKey(config.origin, tag, name), config.htmlTtl, 'no-cache', async () => {
    try {
      return await renderCatalogPage(sb, id, incomingAfter, config);
    } catch (error) {
      if (error instanceof UpstreamError) return unavailable(config, 'This publication');
      throw error;
    }
  });
}

interface TargetInfo {
  state: PageState;
  title?: string;
}

async function resolveTargets(sb: Supabase, ids: string[]): Promise<Map<string, TargetInfo>> {
  const out = new Map<string, TargetInfo>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await sb.catalog('publications', [
      ['select', 'id,title'],
      ['id', `in.(${chunk.join(',')})`],
      ['limit', '100'],
    ]);
    for (const row of rows) {
      if (typeof row.id === 'string') {
        out.set(row.id, { state: 'catalog', ...(typeof row.title === 'string' ? { title: row.title } : {}) });
      }
    }
  }
  const rest = ids.filter((id) => !out.has(id)).slice(0, MAX_TARGET_STATE_LOOKUPS);
  const states = await Promise.all(rest.map((id) => pageState(sb, id)));
  rest.forEach((id, i) => {
    const state = states[i];
    if (state) out.set(id, { state });
  });
  return out;
}

function relationsText(value: unknown): string {
  const relations = asStrings(value);
  return relations.length ? relations.join(', ') : '';
}

function outgoingItem(row: Record<string, unknown>, targets: Map<string, TargetInfo>): SafeHtml {
  const target = typeof row.target === 'string' ? row.target : '';
  const parsed = parseCitationTarget(target);
  const link = citationLink(target, parsed?.kind === 'doi' ? parsed.value : null);
  let main: SafeHtml;
  if (link.kind === 'sci') {
    const info = targets.get(link.id);
    if (info?.state === 'catalog') {
      main = html`<a href="${publicationPath(link.id)}">${info.title ?? target}</a> <span class="target mono">${target}</span>`;
    } else if (info?.state === 'lookup_only') {
      main = html`<a class="target mono" href="${readerPath(link.id)}">${target}</a> <span class="muted">registered outside the catalog · open in reader</span>`;
    } else if (info?.state === 'blocked') {
      main = html`<span class="target mono">${target}</span> <span class="muted">unavailable</span>`;
    } else if (info?.state === 'unknown') {
      main = html`<span class="target mono">${target}</span> <span class="muted">not known to Sciscape</span>`;
    } else {
      main = html`<a class="target mono" href="${publicationPath(link.id)}">${target}</a>`;
    }
  } else if (link.kind === 'doi' || link.kind === 'url') {
    main = html`<a class="target" href="${link.href}" rel="nofollow ugc noopener noreferrer">${target}</a>`;
  } else {
    main = html`<span class="target">${target}</span>`;
  }
  const relations = relationsText(row.relations);
  return html`<li class="citation">${relations ? html`<span class="relation">${relations}</span>` : ''}${main}${
    typeof row.reason === 'string' ? html`<p>${row.reason}</p>` : ''
  }</li>`;
}

async function renderCatalogPage(
  sb: Supabase,
  id: string,
  incomingAfter: { source: string; position: number } | null,
  config: Config,
): Promise<Response> {
  const incomingParams: [string, string][] = [
    ['select', 'source_id,position,relations,reason'],
    ['target_key', `eq.sci:sha256:${id}`],
    ['order', 'source_id.asc,position.asc'],
    ['limit', String(INCOMING_PAGE + 1)],
  ];
  if (incomingAfter) {
    incomingParams.push([
      'or',
      `(source_id.gt.${incomingAfter.source},and(source_id.eq.${incomingAfter.source},position.gt.${incomingAfter.position}))`,
    ]);
  }
  const [rows, outgoing, incoming, counts] = await Promise.all([
    sb.catalog('publications', [
      ['select', PUBLICATION_COLUMNS],
      ['id', `eq.${id}`],
      ['limit', '1'],
    ]),
    sb.catalog('citations', [
      ['select', 'position,target,relations,reason'],
      ['source_id', `eq.${id}`],
      ['order', 'position.asc'],
      ['limit', '1000'],
    ]),
    sb.catalog('citations', incomingParams),
    sb.catalog('citation_counts', [
      ['select', 'count'],
      ['target_key', `eq.sci:sha256:${id}`],
    ]),
  ]);
  const row = rows[0];
  if (!row) {
    // Moderation or admission changed between the state check and the read.
    throw new UpstreamError('catalog row disappeared');
  }
  const sciTargets = [
    ...new Set(
      outgoing
        .map((c) => (typeof c.target === 'string' ? /^sci:sha256:([0-9a-f]{64})$/.exec(c.target)?.[1] : undefined))
        .filter((v): v is string => v !== undefined),
    ),
  ];
  const incomingVisible = incoming.slice(0, INCOMING_PAGE);
  const sourceIds = [
    ...new Set(incomingVisible.map((c) => c.source_id).filter((v): v is string => typeof v === 'string' && DIGEST_RE.test(v))),
  ];
  const [targets, sources] = await Promise.all([resolveTargets(sb, sciTargets), resolveTargets(sb, sourceIds)]);
  const incomingCount = Number(counts[0]?.count) || 0;
  let incomingNext: string | null = null;
  const lastIncoming = incomingVisible[incomingVisible.length - 1];
  if (incoming.length > INCOMING_PAGE && lastIncoming && typeof lastIncoming.source_id === 'string') {
    incomingNext = `${publicationPath(id)}?in_after=${lastIncoming.source_id}.${Number(lastIncoming.position)}#cited-by`;
  }
  const body = renderPublication(
    config,
    row,
    outgoing,
    incomingVisible,
    incomingCount,
    incomingNext,
    incomingAfter !== null,
    targets,
    sources,
  );
  return htmlResponse(body, { noindex: incomingAfter !== null });
}

function renderPublication(
  config: Config,
  row: Record<string, unknown>,
  outgoing: Record<string, unknown>[],
  incoming: Record<string, unknown>[],
  incomingCount: number,
  incomingNext: string | null,
  continuation: boolean,
  targets: Map<string, TargetInfo>,
  sources: Map<string, TargetInfo>,
): string {
  const id = row.id as string;
  const title = typeof row.title === 'string' ? row.title : id;
  const abstract = typeof row.abstract === 'string' ? row.abstract : '';
  const categories = asCategories(row.categories);
  const keywords = asStrings(row.keywords);
  const x = keyX(row.public_key);
  const statuses = accountStatuses(asAccounts(row.admission_accounts), asAccounts(row.current_accounts));
  const canonical = `${config.origin}${publicationPath(id)}`;
  const descriptors = asStrings(row.descriptors);
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'ScholarlyArticle',
    '@id': canonical,
    url: canonical,
    name: title,
    headline: truncate(title, 110),
    abstract,
    identifier: `sha256:${id}`,
    isAccessibleForFree: true,
    datePublished: isoTime(row.accepted_at) || undefined,
    publisher: { '@type': 'Organization', name: 'Sciscape', url: config.origin },
  };
  if (keywords.length) jsonLd.keywords = keywords;
  if (categories.length) {
    jsonLd.about = categories.map((c) => ({
      '@type': 'DefinedTerm',
      termCode: c.code,
      inDefinedTermSet: c.scheme,
      ...(categoryLabel(c.scheme, c.code) ? { name: categoryLabel(c.scheme, c.code) } : {}),
    }));
  }
  // Structured citations mirror the visible links: catalog pages, DOI resolver URLs, HTTP(S) URLs.
  const citationRefs: string[] = [];
  for (const c of outgoing) {
    const t = typeof c.target === 'string' ? c.target : '';
    const parsed = parseCitationTarget(t);
    const link = citationLink(t, parsed?.kind === 'doi' ? parsed.value : null);
    if (link.kind === 'sci' && targets.get(link.id)?.state === 'catalog') citationRefs.push(`${config.origin}${publicationPath(link.id)}`);
    else if (link.kind === 'doi' || link.kind === 'url') citationRefs.push(link.href);
  }
  if (citationRefs.length) jsonLd.citation = citationRefs;

  const sourceStatus = Array.isArray(row.source_status) ? (row.source_status as Record<string, unknown>[]) : [];
  return page({
    title: `${title} · Sciscape`,
    description: truncate(abstract, 300),
    canonical,
    noindex: continuation,
    page: 'publication',
    scripts: ['/assets/reader.js'],
    assetVersion: config.assetVersion,
    head: jsonLdScript(jsonLd),
    body: html`<a class="back" href="/">← All publications</a>
<article id="content" class="publication" data-sci-id="${id}">
<div class="publication-heading">
${categoryLinks(categories)}
<h1>${title}</h1>
<p class="abstract">${abstract}</p>
${keywords.length ? html`<p class="keywords">${keywords.join(' · ')}</p>` : ''}
<div class="dates"><span>Admitted <time datetime="${isoTime(row.accepted_at)}">${formatTime(row.accepted_at)}</time></span><span>${plural(incomingCount, 'citing publication', 'citing publications')}</span><button type="button" class="report-link" data-report-id="${id}">Report</button></div>
</div>
<div class="layout reader-layout">
<section>
<section id="reader-app" class="reader" data-sci-mode="publication" data-sci-id="${id}" aria-live="polite">
<noscript><p class="problem">The reader needs JavaScript to fetch and verify files. <a href="${readerPath(id)}">Reader</a></p></noscript>
</section>
<section class="citations-section" id="references"><div class="section-heading"><h2>References</h2><span class="muted">${outgoing.length.toLocaleString('en-US')}</span></div>
${outgoing.length ? html`<ol class="citation-list">${outgoing.map((c) => outgoingItem(c, targets))}</ol>` : html`<p class="small">No references were declared.</p>`}
</section>
<section class="citations-section" id="cited-by"><div class="section-heading"><h2>Cited by</h2><span class="muted">${plural(incomingCount, 'publication', 'publications')}</span></div>
<p class="small">Public catalog entries on Sciscape.</p>
${
  incoming.length
    ? html`<ul class="citation-list">${incoming.map((c) => {
        const source = typeof c.source_id === 'string' ? c.source_id : '';
        const info = sources.get(source);
        const relations = relationsText(c.relations);
        return html`<li class="citation">${relations ? html`<span class="relation">${relations}</span>` : ''}<a href="${publicationPath(source)}">${info?.title ?? source}</a>${
          typeof c.reason === 'string' ? html`<p>${c.reason}</p>` : ''
        }</li>`;
      })}</ul>`
    : html`<p class="small">${continuation ? 'No more incoming citations.' : 'No incoming citations on Sciscape.'}</p>`
}
${incomingNext ? html`<p><a href="${incomingNext}" rel="next">More citing publications</a></p>` : ''}
${continuation ? html`<p><a href="${publicationPath(id)}#cited-by">First page of citations</a></p>` : ''}
</section>
</section>
<aside class="record reader-sidebar" aria-label="Publication details">
<div data-reader-sidebar></div>
<section><h2>Publication record</h2><p class="data-label">Catalog data</p>
<dl>
<dt>Publication ID</dt><dd class="mono">${id}</dd>
<dt>Signer</dt><dd>${signerLink(x)}${x ? html`<div class="mono small">${x}</div>` : ''}</dd>
<dt>Key revocation</dt><dd>${row.revoked === true ? html`<span class="revoked">Revoked (verified revocation known to Sciscape)</span>` : 'No revocation known to Sciscape'}</dd>
<dt>Account associations</dt><dd>${
      statuses.length
        ? html`<ul class="plain-list">${statuses.map((s) => html`<li>${accountBadges([s], row.publisher_names)} <span class="small">${statusLabel(s)}</span></li>`)}</ul>`
        : 'None'
    }${typeof row.association_checked_at === 'string' ? html`<div class="small">Last checked ${formatTime(row.association_checked_at)}</div>` : ''}</dd>
<dt>Admitted</dt><dd><time datetime="${isoTime(row.accepted_at)}">${formatTime(row.accepted_at)}</time></dd>
<dt>Registered sources</dt><dd>${
      descriptors.length
        ? html`<ul class="plain-list sources">${descriptors.map((d) => {
            const status = sourceStatus.find((s) => s.descriptor === d)?.status;
            const href = safeExternalUrl(d);
            return html`<li>${href?.startsWith('https:') ? html`<a class="mono small" href="${href}" rel="nofollow noopener noreferrer">${d}</a>` : html`<span class="mono small">${d}</span>`}${
              typeof status === 'string' && status !== 'ok' ? html` <span class="small muted">(${status})</span>` : ''
            }</li>`;
          })}</ul>`
        : 'None currently available'
    }</dd>
</dl>
<p class="small">Command line: <code>sci pull sha256:${id}</code></p>
</section>
</aside>
</div>
</article>`,
  });
}

/** `/p/{prefix}`: never cached, never indexed, uniqueness rechecked per request. */
async function prefixRoute(prefix: string, config: Config, deps: Deps): Promise<Response> {
  const headers = noindexHeaders();
  const sb = new Supabase(config, deps);
  let result: unknown;
  try {
    result = await sb.rpc('prefix_lookup', { prefix });
  } catch (error) {
    if (error instanceof UpstreamError) {
      const r = unavailable(config, 'Prefix lookup');
      r.headers.set('X-Robots-Tag', 'noindex');
      r.headers.set('Cache-Control', 'no-store');
      return r;
    }
    throw error;
  }
  const o = result as { matches?: unknown; has_more?: unknown } | null;
  if (!o || !Array.isArray(o.matches)) {
    const r = unavailable(config, 'Prefix lookup');
    r.headers.set('X-Robots-Tag', 'noindex');
    return r;
  }
  const matches = o.matches
    .filter(
      (m): m is { id: string; state?: unknown; title?: unknown } =>
        !!m && typeof m === 'object' && DIGEST_RE.test(String((m as { id?: unknown }).id)),
    )
    .filter((m) => m.id.startsWith(prefix))
    .slice(0, 20);
  const hasMore = o.has_more === true;
  if (matches.length === 1 && !hasMore) {
    return redirect(publicationPath((matches[0] as { id: string }).id), 302, { ...headers, 'Cache-Control': 'no-store' });
  }
  if (matches.length === 0) {
    return htmlResponse(
      messagePage({
        title: 'No matching publication',
        heading: 'No matching publication',
        body: html`<p>No public publication ID starts with <code class="mono">${prefix}</code>.</p><p><a href="/">Search the catalog</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status: 404, noindex: true, cacheControl: 'no-store' },
    );
  }
  const items = matches.map((m) => {
    const title = m.state === 'catalog' && typeof m.title === 'string' ? m.title : null;
    return html`<li><a class="mono" href="${publicationPath(m.id)}">${m.id}</a>${title ? html`<div>${title}</div>` : html`<div class="small muted">Registered outside the catalog</div>`}</li>`;
  });
  return htmlResponse(
    messagePage({
      title: 'Several matching publications',
      heading: 'Several matching publications',
      body: html`<p>Publication IDs starting with <code class="mono">${prefix}</code>:</p><ul class="prefix-matches">${items}</ul>${
        hasMore ? html`<p>More than ${matches.length} publications match. Use a longer prefix.</p>` : ''
      }`,
      assetVersion: config.assetVersion,
    }),
    { status: 200, noindex: true, cacheControl: 'no-store' },
  );
}
