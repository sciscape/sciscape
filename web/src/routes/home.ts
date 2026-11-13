/** `GET /`: catalog list with filters, sort modes, and keyset pagination. */
import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import {
  catalogParams,
  encodeCursor,
  type Filters,
  type HomeQuery,
  homeSearch,
  isFiltered,
  LIST_COLUMNS,
  PAGE_SIZE,
  parseHomeQuery,
  SORTS,
  type Sort,
} from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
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
import { formatTime, html, isoTime, plural, type SafeHtml, safeJson } from '../html/html.ts';
import { catalogIntroduction, catalogSidebar, messagePage, page } from '../html/layout.ts';
import { htmlResponse, redirect } from '../http.ts';
import { categoryLabel } from '../shared/categories.ts';
import { checkArchiveUrl, DIGEST_RE, firstPreviewImage, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

interface CatalogPage {
  rows: Record<string, unknown>[];
  continuation: Record<string, unknown> | null;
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
  const indexable = !isFiltered(query.filters) && query.sort === 'latest';
  const sb = new Supabase(config, deps);
  let tag: string;
  try {
    tag = await cacheTag(sb);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config);
    throw error;
  }
  const search = homeSearch(query.filters, query.sort, query.cursor);
  const key = cacheKey(config.origin, tag, `home${search}`);
  return cached(deps, ctx, key, config.htmlTtl, 'no-cache', async () => {
    try {
      const [result, totals] = await Promise.all([
        loadPage(sb, query),
        cachedJson<Totals | null>(deps, ctx, cacheKey(config.origin, tag, 'totals'), 60, () => loadTotals(sb)).catch((error) => {
          // Summary counts are optional; a failed count must not hide available publications.
          if (error instanceof UpstreamError) return null;
          throw error;
        }),
      ]);
      const body = renderHome(config, query, result, totals, indexable, search);
      return htmlResponse(body, { noindex: !indexable, cacheControl: totals === null ? 'no-store' : 'no-cache' });
    } catch (error) {
      if (error instanceof UpstreamError) return unavailable(config);
      throw error;
    }
  });
}

/** Select a bounded page before evaluating the catalog view's expensive display columns. */
async function loadPage(sb: Supabase, query: HomeQuery): Promise<CatalogPage> {
  const column = SORTS[query.sort].column;
  const candidates = await sb.catalog(
    'publications',
    catalogParams(query).map(([name, value]) => [name, name === 'select' ? `id,accepted_at${column ? `,${column}` : ''}` : value]),
    'candidates',
  );
  if (candidates.length === 0) return { rows: [], continuation: null };
  if (candidates.length > PAGE_SIZE + 1 || candidates.some((row) => typeof row.id !== 'string' || !DIGEST_RE.test(row.id))) {
    console.error('sciscape catalog page invalid', { phase: 'candidates', reason: 'invalid page IDs' });
    throw new UpstreamError('invalid catalog page IDs');
  }
  const select = column && column !== 'citing_publications' ? `${LIST_COLUMNS},${column}` : LIST_COLUMNS;
  // A separate ID-filtered read lets Postgres push the literal IDs through the security
  // barrier. Joining a CTE to the view still expands display data for the whole catalog.
  // Both reads use the public view, so rows blocked between reads are never returned.
  const details = await sb.catalog(
    'publications',
    [
      ['select', select],
      ['id', `in.(${candidates.map((row) => row.id).join(',')})`],
      ['limit', String(PAGE_SIZE + 1)],
    ],
    'details',
  );
  const byId = new Map(details.map((row) => [row.id, row]));
  const rows = candidates.flatMap((candidate) => {
    const row = byId.get(candidate.id);
    // Preserve the selection order and its cursor values if citation counts change.
    return row ? [{ ...row, accepted_at: candidate.accepted_at, ...(column ? { [column]: candidate[column] } : {}) }] : [];
  });
  // Hydration can lose rows to moderation. The candidate sentinel still proves
  // another page may exist. If every row disappeared, advance past this batch.
  const continuation = candidates.length > PAGE_SIZE ? (rows.slice(0, PAGE_SIZE).at(-1) ?? candidates.at(-1) ?? null) : null;
  return { rows, continuation };
}

async function loadTotals(sb: Supabase): Promise<Totals | null> {
  const rows = await sb.catalog('totals', [['select', 'publications,citations']], 'totals');
  const row = rows[0];
  if (!row) return null;
  const publications = Number(row.publications);
  const citations = Number(row.citations);
  return Number.isFinite(publications) && Number.isFinite(citations) ? { publications, citations } : null;
}

function sortSelect(sort: Sort): SafeHtml {
  return html`<label for="sort" class="sr-only">Sort by</label><select id="sort" name="sort">${(Object.keys(SORTS) as Sort[]).map(
    (s) =>
      html`<option value="${s}"${s === sort ? html` selected` : ''}>${s === 'rated' ? 'Top rated' : s === 'latest' ? 'Newest' : s === 'cited' ? 'Most cited' : `Cited · ${s.slice(5)}`}</option>`,
  )}</select>`;
}

function filterForm(query: HomeQuery): SafeHtml {
  const f = query.filters;
  return html`<form id="filters" role="search" method="get" action="/">
<label class="search-label" for="search">Search publications</label>
<div class="search-main">
<div class="search-row">
<svg class="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
<input id="search" name="q" type="search" placeholder="Search…" aria-describedby="search-hint" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="search-suggestions" maxlength="300" autocomplete="off" value="${f.q ?? ''}">
<button class="search-action" type="submit">Search</button>
<div class="search-sort">${sortSelect(query.sort)}</div>
</div>
<div id="search-suggestions" class="search-suggestions" role="listbox" aria-label="Search or add a filter" hidden></div>
</div>
<p id="search-hint" class="sr-only">Type to search, or choose a suggestion to add a subject, domain, or signer key filter.</p>
${f.scheme !== undefined && f.code !== undefined ? html`<input type="hidden" name="subject" value="${`${f.scheme}:${f.code}`}">` : ''}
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
      html`<a class="filter-chip" href="${without('prefix')}" aria-label="Remove ID prefix filter"><span class="chip-label">ID: ${f.prefix}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (f.scheme !== undefined && f.code !== undefined) {
    const label = categoryLabel(f.scheme, f.code);
    items.push(
      html`<a class="filter-chip" href="${without('scheme')}" aria-label="Remove subject filter" title="${f.scheme}: ${f.code}"><span class="chip-label">Subject: ${label || f.code}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  }
  if (f.domain !== undefined)
    items.push(
      html`<a class="filter-chip" href="${without('domain')}" aria-label="Remove domain filter"><span class="chip-label">Domain: ${f.domain}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (f.key !== undefined)
    items.push(
      html`<a class="filter-chip" href="${without('key')}" aria-label="Remove signer key filter" title="${f.key}"><span class="chip-label">Key: ${f.key.slice(0, 8)}…${f.key.slice(-4)}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  if (!items.length) return html``;
  return html`<div class="active-filters" aria-label="Active filters">${items}<a class="clear-filters" href="/${homeSearch(f.q ? { q: f.q } : {}, sort)}">Clear all</a></div>`;
}

function excerptSafeAbstract(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function citationCountLabel(count: number, sort: Sort): string {
  const window = { cited24h: '24h', cited48h: '48h', cited7d: '7d' }[sort as string];
  return `${plural(count, 'citation', 'citations')}${window ? ` from publications admitted in the past ${window}` : ''}`;
}

export function renderRow(row: Record<string, unknown>, sort: Sort, origin: string): SafeHtml {
  const id = typeof row.id === 'string' && DIGEST_RE.test(row.id) ? row.id : null;
  if (!id) return html``;
  const title = typeof row.title === 'string' ? row.title : id;
  const column = sort === 'rated' ? 'citing_publications' : (SORTS[sort].column ?? 'citing_publications');
  const count = Number(row[column]) || 0;
  const countLabel = citationCountLabel(count, sort);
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
${categoryLinks(asCategories(row.categories))}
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
): string {
  const visible = result.rows.slice(0, PAGE_SIZE);
  const last = result.continuation;
  let next: string | null = null;
  if (last && typeof last.id === 'string' && typeof last.accepted_at === 'string') {
    const column = SORTS[query.sort].column;
    const cursor = encodeCursor(query.filters, query.sort, {
      accepted_at: last.accepted_at,
      id: last.id,
      ...(column ? { count: Number(last[column]) || 0 } : {}),
    });
    next = `/${homeSearch(query.filters, query.sort, cursor)}`;
  }
  const heading = html`<h1 class="header-title"><span>${totals ? `${totals.publications.toLocaleString('en-US')} ` : ''}Publications</span>${
    totals ? html`<span id="citation-total"> · ${totals.citations.toLocaleString('en-US')} Citations</span>` : ''
  }</h1>`;
  const list = visible.length
    ? visible.map((row) => renderRow(row, query.sort, config.origin))
    : html`<p class="empty">${next ? 'These publications are no longer available. Continue to the next page.' : query.after ? 'No more publications.' : 'No publications match these filters.'}</p>`;
  const filtered = isFiltered(query.filters);
  const title = filtered || query.sort !== 'latest' ? 'Catalog search · sciscape' : 'sciscape · SCI publications';
  return page({
    title,
    description: 'Signed, portable scientific publications indexed by sciscape. Read, verify, and build on research.',
    ...(indexable ? { canonical: `${config.origin}/${search}` } : {}),
    noindex: !indexable,
    page: 'feed',
    heading,
    scripts: ['/assets/home.js'],
    assetVersion: config.assetVersion,
    body: html`${catalogIntroduction(true)}
<div class="layout">
<section id="content">
${filterForm(query)}
<div id="publications">${list}</div>
${next ? html`<a id="more" class="more" href="${next}" rel="next">Load more publications</a>` : ''}
${query.after ? html`<p class="pager-start"><a href="/${homeSearch(query.filters, query.sort)}">Back to the first page</a></p>` : ''}
</section>
${catalogSidebar()}
</div>`,
  });
}
