/** `GET /`: catalog list with filters, sort modes, and keyset pagination. */
import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import {
  dateRange,
  defaultSort,
  encodeCursor,
  type Filters,
  type HomeQuery,
  homeSearch,
  PAGE_SIZE,
  parseHomeQuery,
  SORTS,
  type Sort,
} from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { asCategories } from '../html/components.ts';
import { html, type SafeHtml } from '../html/html.ts';
import { catalogIntroduction, catalogSidebar, messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse, jsonError, jsonResponse, methodNotAllowed, optionsResponse, redirect } from '../http.ts';
import { ACCOUNT_LABELS, parseAccountFilter } from '../shared/affiliations.ts';
import { CAMPAIGN_FIELDS, isCampaignField } from '../shared/campaign-scope.ts';
import { categoryLabel } from '../shared/categories.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

import { type CampaignSelection, campaignSidebar, homepageCampaigns } from './campaigns.ts';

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
  if (query.filters.campaign) {
    const sb = new Supabase(config, deps);
    const scope = await sb.rpc('campaign_info', { p_scope: query.filters.campaign });
    if (!scope)
      return htmlResponse(
        messagePage({
          title: 'Campaign not found',
          heading: 'Campaign not found',
          body: html`<p><a href="/campaigns">Browse campaigns</a></p>`,
          assetVersion: config.assetVersion,
        }),
        { status: 404, noindex: true, cacheControl: 'no-store' },
      );
    const info = scope as Record<string, unknown>;
    const title =
      typeof info.canonical_title === 'string' ? info.canonical_title : typeof info.title === 'string' ? info.title : 'Campaign papers';
    const result = await loadPage(sb, query, query.after?.asOf ?? deps.now().toISOString());
    return htmlResponse(renderHome(config, query, result, null, undefined, false, '', title), { noindex: true, cacheControl: 'no-store' });
  }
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
      const [result, campaigns, totals] = await Promise.all([
        loadPage(sb, query, asOf),
        indexable && !query.cursor
          ? homepageCampaigns(sb).catch((error) => {
              if (error instanceof UpstreamError) return null;
              throw error;
            })
          : undefined,
        cachedJson<Totals | null>(deps, ctx, cacheKey(config.origin, tag, 'totals'), 60, () => loadTotals(sb)).catch((error) => {
          // Summary counts are optional; a failed count must not hide available publications.
          if (error instanceof UpstreamError) return null;
          throw error;
        }),
      ]);
      const body = renderHome(config, query, result, totals, campaigns, indexable, search);
      return htmlResponse(body, { noindex: !indexable, cacheControl: totals === null || campaigns === null ? 'no-store' : 'no-cache' });
    } catch (error) {
      if (error instanceof UpstreamError) return unavailable(config);
      throw error;
    }
  });
}

/** Select and hydrate a bounded page in the same database snapshot. */
async function loadPage(sb: Supabase, query: HomeQuery, asOf: string, pageSize = PAGE_SIZE): Promise<CatalogPage> {
  const range = dateRange(query.filters);
  const since = range === 'all' ? undefined : new Date(Date.parse(asOf) - (range === '24h' ? 1 : 7) * 86_400_000).toISOString();
  const rows = await sb.searchCatalog({
    ...query.filters,
    sort: query.sort,
    since,
    asOf,
    after: query.after,
    ...(pageSize === PAGE_SIZE ? {} : { pageSize }),
  });
  if (
    !Array.isArray(rows) ||
    rows.length > pageSize + 1 ||
    rows.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id) || typeof row.accepted_at !== 'string')
  ) {
    console.error('sciscape invalid search results', { phase: 'search' });
    throw new UpstreamError('invalid catalog search results');
  }
  return { rows, continuation: rows.length > pageSize ? rows[pageSize - 1] : null, asOf };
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
<p id="search-hint" class="sr-only">Type to search, or choose a suggestion to filter by publisher name, account, subject, keyword, or signer key. Enter a handle with or without @ to see GitHub and Hugging Face options.</p>
${f.publisher !== undefined ? html`<input type="hidden" name="publisher" value="${f.publisher}">` : ''}
${f.scheme !== undefined && f.code !== undefined ? html`<input type="hidden" name="subject" value="${`${f.scheme}:${f.code}`}">` : ''}
${(f.tags ?? []).map((tag) => html`<input type="hidden" name="tag" value="${tag}">`)}
${f.account !== undefined ? html`<input type="hidden" name="account" value="${f.account}">` : ''}
${f.key !== undefined ? html`<input type="hidden" name="key" value="${f.key}">` : ''}
${activeFilters(f, query.sort)}
${f.prefix !== undefined ? html`<input type="hidden" name="prefix" value="${f.prefix}">` : ''}
${f.campaign ? html`<input type="hidden" name="campaign" value="${f.campaign}">` : ''}
${f.membership ? html`<input type="hidden" name="membership" value="${f.membership}">` : ''}
</form>`;
}

function activeFilters(f: Filters, sort: Sort): SafeHtml {
  const items: SafeHtml[] = [];
  const without = (name: keyof Filters): string => {
    const copy: Filters = { ...f };
    delete copy[name];
    if (name === 'campaign') delete copy.membership;
    if (name === 'scheme' || name === 'code') {
      delete copy.scheme;
      delete copy.code;
    }
    return `/${homeSearch(copy, sort)}`;
  };
  if (f.campaign) {
    const label = isCampaignField(f.campaign) ? CAMPAIGN_FIELDS[f.campaign].title : 'This campaign';
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('campaign')}" aria-label="Remove campaign filter"><span class="chip-label">${label}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
    if (isCampaignField(f.campaign)) {
      const all = `/${homeSearch({ ...f, membership: undefined }, sort)}`;
      const contributions = `/${homeSearch({ ...f, membership: 'contributions' }, sort)}`;
      items.push(
        html`<nav class="membership-toggle" aria-label="Paper membership"><a href="${all}" aria-current="${f.membership ? 'false' : 'page'}">All papers</a><a href="${contributions}" aria-current="${f.membership ? 'page' : 'false'}">Campaign contributions</a></nav>`,
      );
    }
  }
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
  const account = f.account === undefined ? null : parseAccountFilter(f.account);
  if (account) {
    const label = ACCOUNT_LABELS[account.type];
    const id = account.type === 'domain' ? account.id : `@${account.id}`;
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('account')}" aria-label="Remove ${label} filter for ${id}"><span class="chip-label">${label}: ${id}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
  }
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

function scopedAttribution(matches: unknown): SafeHtml {
  if (!matches || typeof matches !== 'object') return html``;
  const record = matches as Record<string, unknown>;
  const subjects = asCategories(record.subjects).map(({ scheme, code }) => categoryLabel(scheme, code) ?? code);
  const charters = Array.isArray(record.cited_campaigns)
    ? record.cited_campaigns
        .slice(0, 3)
        .flatMap((row: { id?: unknown; title?: unknown }) =>
          typeof row?.id === 'string' && DIGEST_RE.test(row.id) && typeof row.title === 'string'
            ? [html`<a href="${publicationPath(row.id)}">${row.title}</a>`]
            : [],
        )
    : [];
  const citations = charters.map((link, index) => html`${index ? ' · ' : ''}${link}`);
  return html`<div class="scope-matches">
    ${subjects.length ? html`<span>Subjects ${subjects.join(' · ')}</span>` : ''}
    ${citations.length ? html`<span>Cites ${citations}</span>` : ''}
  </div>`;
}

function renderHome(
  config: Config,
  query: HomeQuery,
  result: CatalogPage,
  totals: Totals | null,
  campaigns: CampaignSelection | null | undefined,
  indexable: boolean,
  search: string,
  scopeTitle?: string,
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
  const campaignPanel = campaigns === undefined ? html`<a href="/campaigns">Research campaigns</a>` : campaignSidebar(campaigns);
  const heading = scopeTitle
    ? html`<h1 class="header-title">${scopeTitle}</h1>`
    : html`<h1 class="header-title"><span>${totals ? `${totals.publications.toLocaleString('en-US')} ` : ''}Publications</span>${
        totals ? html`<span id="citation-total"> · ${totals.citations.toLocaleString('en-US')} Citations</span>` : ''
      }</h1>`;
  const list = visible.length
    ? visible.map((row) =>
        renderRow(
          row,
          query.sort,
          config.origin,
          query.filters,
          undefined,
          query.filters.campaign ? scopedAttribution(row.campaign_matches) : undefined,
        ),
      )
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
    body: html`${scopeTitle ? html`<nav class="scoped-search-nav"><a href="/campaigns">Research campaigns</a><span aria-hidden="true">/</span><span>Search papers</span></nav>` : catalogIntroduction(true)}
<div class="campaign-mobile">${campaignPanel}</div>
<div class="layout">
<section id="content">
${filterForm(query)}
<div id="publications">${list}</div>
${next ? html`<a id="more" class="more" href="${next}" rel="${indexable ? 'next' : 'next nofollow'}">Load more publications</a>` : ''}
${query.after ? html`<p class="pager-start"><a href="/${homeSearch(query.filters, query.sort)}">Back to the first page</a></p>` : ''}
</section>
${catalogSidebar(campaignPanel)}
</div>`,
  });
}
/** JSON representation of the same catalog query used by the HTML search. */
export async function searchRoute(request: Request, config: () => Config, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  const url = new URL(request.url);
  const limits = url.searchParams.getAll('limit');
  const limit = limits[0] ?? String(PAGE_SIZE);
  if (limits.length > 1 || !/^(?:[1-9][0-9]?|100)$/.test(limit)) {
    return jsonError(400, 'invalid_search', 'The result limit must be between 1 and 100.');
  }
  const pageSize = Number(limit);
  url.searchParams.delete('limit');
  const parsed = parseHomeQuery(url.searchParams, false);
  if (parsed.kind !== 'ok') {
    return jsonError(400, 'invalid_search', parsed.kind === 'error' ? parsed.message : 'Invalid search parameters.');
  }

  const query = parsed.query;
  const sb = new Supabase(config(), deps);
  const scope = query.filters.campaign ? await sb.rpc('campaign_info', { p_scope: query.filters.campaign }) : null;
  if (query.filters.campaign && !scope) return jsonError(404, 'campaign_not_found', 'Campaign not found.');
  const result = await loadPage(sb, query, query.after?.asOf ?? deps.now().toISOString(), pageSize);
  const last = result.continuation;
  return jsonResponse(
    {
      scope,
      results: result.rows.slice(0, pageSize).map((row) => ({
        id: row.id,
        title: row.title,
        abstract: row.abstract,
        public_key: row.public_key,
        accepted_at: row.accepted_at,
        categories: row.categories,
        keywords: row.keywords,
        revoked: row.revoked,
        citing_publications: row.citing_publications,
        upvotes: row.upvotes,
        downvotes: row.downvotes,
        proven_at: row.proven_at,
        publisher_names: row.publisher_names,
        admission_accounts: row.admission_accounts,
        ...(row.campaign_matches === undefined ? {} : { campaign_matches: row.campaign_matches }),
      })),
      next_cursor: last
        ? encodeCursor(query.filters, query.sort, {
            accepted_at: String(last.accepted_at),
            id: String(last.id),
            count: Number(last.sort_value) || 0,
            asOf: result.asOf,
          })
        : null,
    },
    200,
    'no-store',
  );
}
