/** `GET /`: catalog list with filters, sort modes, and keyset pagination. */
import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import {
  dateRange,
  defaultSort,
  encodeCursor,
  type Filters,
  type HomeQuery,
  homeSearch,
  normalizeTag,
  PAGE_SIZE,
  parseHomeQuery,
  SORTS,
  type Sort,
} from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { type Campaign, campaignSidebar } from '../html/campaigns.ts';
import {
  accountBadges,
  accountStatuses,
  asAccounts,
  asCategories,
  asStrings,
  CHECK_ICON,
  categoryLinks,
  FLAG_ICON,
  keyX,
  LINK_ICON,
  QUOTE_ICON,
  signerLink,
  voteScore,
} from '../html/components.ts';
import { formatTime, html, isoTime, join, plural, type SafeHtml, safeJson } from '../html/html.ts';
import { catalogIntroduction, catalogSidebar, messagePage, page } from '../html/layout.ts';
import { htmlResponse, redirect } from '../http.ts';
import { categoryLabel } from '../shared/categories.ts';
import { checkArchiveUrl, DIGEST_RE, firstPreviewImage, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { loadCampaigns } from './campaigns.ts';

interface CatalogPage {
  rows: Record<string, unknown>[];
  continuation: Record<string, unknown> | null;
  asOf: string;
}

interface Totals {
  publications: number;
  citations: number;
}

function badRequest(message: string, config: Config): Response {
  const body = messagePage({
    title: 'Invalid request',
    heading: 'Invalid catalog request',
    body: html`<p>${message}</p><p><a href="/">Return to the catalog</a></p>`,
    assetVersion: config.assetVersion,
  });
  return htmlResponse(body, { status: 400, noindex: true, cacheControl: 'no-store' });
}

export function unavailable(config: Config, what = 'The catalog'): Response {
  const body = messagePage({
    title: 'Temporarily unavailable',
    heading: 'Temporarily unavailable',
    body: html`<p>${what} is temporarily unavailable. Please retry shortly.</p>`,
    assetVersion: config.assetVersion,
  });
  return htmlResponse(body, { status: 503, noindex: true, cacheControl: 'no-store', headers: { 'Retry-After': '30' } });
}

export async function homeRoute(url: URL, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const parsed = parseHomeQuery(url.searchParams);
  if (parsed.kind === 'error') return badRequest(parsed.message, config);
  if (parsed.kind === 'redirect') return redirect(parsed.location, 302, { 'X-Robots-Tag': 'noindex' });
  const query = parsed.query;
  const indexable =
    Object.keys(query.filters).every((key) => key === 'range') && dateRange(query.filters) === 'all' && query.sort === 'latest';
  const sb = new Supabase(config, deps);
  let tag: string;
  try {
    tag = await cacheTag(sb);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config);
    throw error;
  }
  const search = homeSearch(query.filters, query.sort, query.cursor);
  const now = deps.now().getTime();
  const rolling = dateRange(query.filters) !== 'all';
  const asOf = query.after?.asOf ?? new Date(now).toISOString();
  const key = cacheKey(config.origin, tag, `home${search}${rolling && !query.cursor ? `:${Math.floor(now / 60_000)}` : ''}`);
  return cached(deps, ctx, key, config.htmlTtl, 'no-cache', async () => {
    try {
      const [result, totals, campaigns] = await Promise.all([
        loadPage(sb, query, asOf),
        cachedJson<Totals | null>(deps, ctx, cacheKey(config.origin, tag, 'totals'), 60, () => loadTotals(sb)).catch((error) => {
          // Summary counts are optional; a failed count must not hide available publications.
          if (error instanceof UpstreamError) return null;
          throw error;
        }),
        loadCampaigns(sb).catch((error) => {
          if (error instanceof UpstreamError) return null;
          throw error;
        }),
      ]);
      const body = renderHome(config, query, result, totals, indexable, search, campaigns);
      return htmlResponse(body, { noindex: !indexable, cacheControl: totals === null || campaigns === null ? 'no-store' : 'no-cache' });
    } catch (error) {
      if (error instanceof UpstreamError) return unavailable(config);
      throw error;
    }
  });
}

/** Select and hydrate a bounded page in the same database snapshot. */
async function loadPage(sb: Supabase, query: HomeQuery, asOf: string): Promise<CatalogPage> {
  const range = dateRange(query.filters);
  const since = range === 'all' ? undefined : new Date(Date.parse(asOf) - (range === '24h' ? 1 : 7) * 86_400_000).toISOString();
  const rows = await sb.searchCatalog({
    ...query.filters,
    sort: query.sort,
    since,
    asOf,
    after: query.after,
  });
  if (
    !Array.isArray(rows) ||
    rows.length > PAGE_SIZE + 1 ||
    rows.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id))
  ) {
    console.error('sciscape invalid search results', { phase: 'search' });
    throw new UpstreamError('invalid catalog search results');
  }
  return { rows, continuation: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1] : null, asOf };
}

async function loadTotals(sb: Supabase): Promise<Totals | null> {
  const rows = await sb.catalog('totals', [['select', 'publications,citations']], 'totals');
  const row = rows[0];
  if (!row) return null;
  const publications = Number(row.publications);
  const citations = Number(row.citations);
  return Number.isFinite(publications) && Number.isFinite(citations) ? { publications, citations } : null;
}

function catalogOptions(query: HomeQuery): SafeHtml {
  const { sort, filters } = query;
  const range = dateRange(filters);
  return html`<details class="catalog-options">
<summary aria-label="Sort and date added: ${SORTS[sort].label}${range === 'all' ? '' : ` · ${range}`}"><span>${SORTS[sort].label}${range === 'all' ? '' : ` · ${range}`}</span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>
<div class="catalog-options-panel">
<fieldset><legend>Sort by</legend>${(Object.keys(SORTS) as Sort[])
    .filter((s) => s !== 'relevance' || filters.q)
    .map(
      (s) =>
        html`<label><input type="radio" name="sort" value="${s}"${s === sort ? html` checked` : ''}><span>${SORTS[s].label}</span></label>`,
    )}</fieldset>
<fieldset><legend>Added to catalog</legend>${(
    [
      ['24h', 'Past 24 hours'],
      ['7d', 'Past week'],
      ['all', 'All time'],
    ] as const
  ).map(
    ([value, label]) =>
      html`<label><input type="radio" name="range" value="${value}"${range === value ? html` checked` : ''}><span>${label}</span></label>`,
  )}</fieldset>
<div class="catalog-options-footer"><button class="catalog-options-apply" type="submit">Apply</button></div>
</div>
</details>`;
}

function filterForm(query: HomeQuery): SafeHtml {
  const f = query.filters;
  return html`<form id="filters" class="search-frame" role="search" method="get" action="/">
<label class="search-label" for="search">Search publications</label>
<div class="search-main">
<div class="search-row">
<svg class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
<input id="search" class="search-input" name="q" type="search" placeholder="Search…" aria-describedby="search-hint" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="search-suggestions" maxlength="300" autocomplete="off" value="${f.q ?? ''}">
<button class="search-action" type="submit">Search</button>
<div class="search-sort">${catalogOptions(query)}</div>
</div>
<div id="search-suggestions" class="search-suggestions" role="listbox" aria-label="Search or add a filter" hidden></div>
</div>
<p id="search-hint" class="sr-only">Type to search, or choose a suggestion to filter by publisher name, domain, subject, keyword, or signer key.</p>
${f.publisher !== undefined ? html`<input type="hidden" name="publisher" value="${f.publisher}">` : ''}
${f.scheme !== undefined && f.code !== undefined ? html`<input type="hidden" name="subject" value="${`${f.scheme}:${f.code}`}">` : ''}
${(f.tags ?? []).map((tag) => html`<input type="hidden" name="tag" value="${tag}">`)}
${f.domain !== undefined ? html`<input type="hidden" name="domain" value="${f.domain}">` : ''}
${f.key !== undefined ? html`<input type="hidden" name="key" value="${f.key}">` : ''}
${activeFilters(f, query.sort)}
${f.prefix !== undefined ? html`<input type="hidden" name="prefix" value="${f.prefix}">` : ''}
</form>`;
}

function activeFilters(f: Filters, sort: Sort): SafeHtml {
  const items: SafeHtml[] = [];
  const without = (name: keyof Filters): string => {
    const copy: Filters = { ...f };
    delete copy[name];
    if (name === 'scheme' || name === 'code') {
      delete copy.scheme;
      delete copy.code;
    }
    return `/${homeSearch(copy, sort)}`;
  };
  if (f.prefix !== undefined)
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('prefix')}" aria-label="Remove ID prefix filter"><span class="chip-label">ID: ${f.prefix}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (f.scheme !== undefined && f.code !== undefined) {
    const label = categoryLabel(f.scheme, f.code);
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('scheme')}" aria-label="Remove subject filter" title="${f.scheme}: ${f.code}"><span class="chip-label">Subject: ${label || f.code}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  }
  if (f.domain !== undefined)
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('domain')}" aria-label="Remove domain filter"><span class="chip-label">Domain: ${f.domain}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (f.key !== undefined)
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('key')}" aria-label="Remove signer key filter" title="${f.key}"><span class="chip-label">Key: ${f.key.slice(0, 8)}…${f.key.slice(-4)}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (f.publisher)
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('publisher')}" aria-label="Remove publisher filter"><span class="chip-label">Publisher: ${f.publisher}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  for (const tag of f.tags ?? []) {
    const tags = f.tags?.filter((other) => other !== tag);
    const href = `/${homeSearch({ ...f, tags: tags?.length ? tags : undefined }, sort)}`;
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${href}" aria-label="Remove keyword ${tag}"><span class="chip-label">Keyword: ${tag}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  }
  if (!items.length) return html``;
  return html`<div class="active-filters" aria-label="Active filters">${items}<a class="clear-filters" rel="nofollow" href="/${homeSearch({ q: f.q, range: f.range }, sort)}">Clear all</a></div>`;
}

function excerptSafeAbstract(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function keywordList(links: SafeHtml[]): SafeHtml {
  if (!links.length) return html``;
  const limit = 3;
  const extra = links.slice(limit);
  const disclosure = extra.length
    ? html` · <details class="more-keywords"><summary><span class="sr-only">Additional keywords</span><span class="when-closed" aria-hidden="true">[…]</span><span class="when-open" aria-hidden="true">[less]</span></summary> ${join(extra, ' · ')}</details>`
    : '';
  return html`<div class="keywords" aria-label="Keywords">${join(links.slice(0, limit), ' · ')}${disclosure}</div>`;
}

export function renderRow(row: Record<string, unknown>, sort: Sort, origin: string, filters: Filters = {}): SafeHtml {
  const id = typeof row.id === 'string' && DIGEST_RE.test(row.id) ? row.id : null;
  if (!id) return html``;
  const title = typeof row.title === 'string' ? row.title : id;
  const count = Number(row.citing_publications) || 0;
  const categories = asCategories(row.categories);
  const tags = new Map<string, string>();
  for (const keyword of asStrings(row.keywords)) {
    const tag = normalizeTag(keyword);
    if (tag && !tags.has(tag)) tags.set(tag, keyword);
  }
  const tagLinks = [...tags].map(([tag, label]) => {
    const next = [...new Set([...(filters.tags ?? []), tag])].sort();
    return next.length > 5
      ? html`<span>${label}</span>`
      : html`<a href="/${homeSearch({ ...filters, range: dateRange(filters), tags: next }, sort)}" rel="nofollow">${label}</a>`;
  });
  const countLabel = plural(count, 'citation', 'citations');
  const x = keyX(row.public_key);
  const provenAt = isoTime(row.proven_at);
  const statuses = accountStatuses(asAccounts(row.admission_accounts), asAccounts(row.current_accounts));
  const preview = firstPreviewImage(row.display);
  const descriptors = asStrings(row.descriptors).filter((d) => checkArchiveUrl(d) !== null);
  const thumbnail =
    preview && descriptors.length
      ? html`<div class="pub-thumbnail" data-sci-id="${id}" data-sci-path="${preview.path}" data-sci-descriptors="${safeJson(descriptors)}" data-sci-alt="${preview.caption ?? `Figure for ${title}`}" aria-busy="true"></div>`
      : null;
  return html`<article class="pub" data-id="${id}">
<div class="pub-heading"><a class="title" href="${publicationPath(id)}">${title}</a><span class="publication-metrics"><span class="citation-count" title="${countLabel}">${QUOTE_ICON}<span aria-hidden="true">${count.toLocaleString('en-US')}</span><span class="sr-only">${countLabel}</span></span>${voteScore(id, row.upvotes, row.downvotes)}</span></div>
<div class="pub-meta"><div class="pub-byline">${statuses.length ? accountBadges(statuses, row.publisher_names, true, x) : signerLink(x)}${row.revoked === true ? html`<span class="revoked">key revoked</span>` : ''}<span class="pub-time-action">${provenAt ? html`<span class="pub-date"><span class="meta-separator" aria-hidden="true">·</span><span>by <time datetime="${provenAt}" title="Earliest trusted timestamp retained by sciscape: this signed publication existed by this time">${formatTime(provenAt)}</time></span></span>` : ''}<span class="meta-separator" aria-hidden="true">·</span><span class="pub-actions"><button type="button" class="report-link report-quiet" data-report-id="${id}" aria-label="Report publication" title="Report publication">${FLAG_ICON}<span class="report-label sr-only">Report</span></button><button type="button" class="copy-link" data-copy-url="${origin}/p/${id.slice(0, 12)}" aria-label="Copy publication link" title="Copy short publication link">${LINK_ICON}${CHECK_ICON}</button></span></span></div></div>
<div class="pub-body${thumbnail ? ' with-figure' : ''}">
<div class="pub-text">
<p class="summary"><span class="abstract-text">${excerptSafeAbstract(row.abstract)}</span></p>
${tagLinks.length || categories.length ? html`<div class="publication-topics">${keywordList(tagLinks)}${tagLinks.length && categories.length ? html`<span class="topic-separator" aria-hidden="true"> · </span>` : ''}${categoryLinks(categories)}</div>` : ''}
</div>
${thumbnail}
</div>
</article>`;
}

function renderHome(
  config: Config,
  query: HomeQuery,
  result: CatalogPage,
  totals: Totals | null,
  indexable: boolean,
  search: string,
  campaigns: Campaign[] | null,
): string {
  const visible = result.rows.slice(0, PAGE_SIZE);
  const last = result.continuation;
  let next: string | null = null;
  if (last && typeof last.id === 'string' && typeof last.accepted_at === 'string') {
    const column = SORTS[query.sort].column;
    const pageFilters: Filters = { ...query.filters, range: dateRange(query.filters) };
    const cursor = encodeCursor(pageFilters, query.sort, {
      accepted_at: last.accepted_at,
      id: last.id,
      ...(column ? { count: Number(last.sort_value) || 0 } : {}),
      // Immutable admission-time keysets bound the public archive without a render-time
      // snapshot. Keep its crawlable URLs stable; other feeds retain their time pin.
      ...(indexable ? {} : { asOf: result.asOf }),
    });
    next = `/${homeSearch(pageFilters, query.sort, cursor)}`;
  }
  const heading = html`<h1 class="header-title"><span>${totals ? `${totals.publications.toLocaleString('en-US')} ` : ''}Publications</span>${
    totals ? html`<span id="citation-total"> · ${totals.citations.toLocaleString('en-US')} Citations</span>` : ''
  }</h1>`;
  const list = visible.length
    ? visible.map((row) => renderRow(row, query.sort, config.origin, query.filters))
    : html`<p class="empty">${query.after ? 'No more publications.' : 'No publications match these filters.'}${!query.after && dateRange(query.filters) !== 'all' ? html` <a href="/${homeSearch({ ...query.filters, range: 'all' }, defaultSort({ ...query.filters, range: 'all' }))}">Search all dates</a>` : ''}</p>`;
  const title = indexable ? 'sciscape · SCI publications' : 'Catalog search · sciscape';
  const canonicalSearch =
    indexable && query.after
      ? homeSearch(
          query.filters,
          query.sort,
          encodeCursor(query.filters, query.sort, { accepted_at: query.after.accepted_at, id: query.after.id }),
        )
      : search;
  return page({
    title,
    description: 'Signed, portable scientific publications indexed by sciscape. Read, verify, and build on research.',
    ...(indexable ? { canonical: `${config.origin}/${query.cursor ? canonicalSearch : ''}` } : {}),
    noindex: !indexable,
    page: 'feed',
    heading,
    scripts: ['/assets/home.js'],
    assetVersion: config.assetVersion,
    body: html`${catalogIntroduction(true)}
<details class="campaign-mobile"><summary>Existing campaigns</summary>${campaignSidebar(campaigns)}</details>
<div class="layout">
<section id="content">
${filterForm(query)}
<div id="publications">${list}</div>
${next ? html`<a id="more" class="more" href="${next}" rel="${indexable ? 'next' : 'next nofollow'}">Load more publications</a>` : ''}
${query.after ? html`<p class="pager-start"><a href="/${homeSearch(query.filters, query.sort)}">Back to the first page</a></p>` : ''}
</section>
${catalogSidebar(campaignSidebar(campaigns))}
</div>`,
  });
}
