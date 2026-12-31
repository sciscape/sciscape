/** `GET /`: catalog list with filters, sort modes, and keyset pagination. */
import { cached, cachedJson, cacheKey, homeCacheTags } from '../cache.ts';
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
import { edgeSearch } from '../edge-search.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { launchResearchDialog, researcherPrompt } from '../html/contribution.ts';
import { type Contributor, contributorsSection, loadContributors } from '../html/contributors.ts';
import { frontRow, helpFeatured, interestRank, justIn, landscapeContents, movingQuestions, scorecardBlock } from '../html/front.ts';
import { html, jsonLdScript, type SafeHtml } from '../html/html.ts';
import { landscapeCard } from '../html/landscape.ts';
import { landscapeDigest } from '../html/landscape-digest.ts';
import { catalogIntroduction, catalogSidebar, messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse, redirect } from '../http.ts';
import { indexedSearch, type SearchRow } from '../search-index.ts';
import { accountFilterDisplay, parseAccountFilter } from '../shared/affiliations.ts';
import { campaignDisplayTitle, isCampaignCategory } from '../shared/campaign-category.ts';
import type { CampaignFieldActivity } from '../shared/campaign-scope.ts';
import { categoryLabel } from '../shared/categories.ts';
import { DIGEST_RE } from '../shared/ids.ts';
import { ScopeError, Supabase, UpstreamError } from '../supabase.ts';

import { fieldActivitySidebar } from './campaigns.ts';

interface CatalogPage {
  rows: Record<string, unknown>[];
  continuation: SearchRow | null;
  asOf: string;
  fromSearchIndex?: boolean;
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

function scopeErrorResponse(error: ScopeError, config: Config): Response {
  const heading = error.code === 'scope_too_large' ? 'Campaign scope too large' : 'Campaign scope not found';
  const body = messagePage({
    title: heading,
    heading,
    body: html`<p>${error.message}</p><p><a href="/campaigns">Browse research campaigns</a> · <a href="/">Return to the catalog</a></p>`,
    assetVersion: config.assetVersion,
  });
  return htmlResponse(body, { status: error.httpStatus, noindex: true, cacheControl: 'no-store' });
}

async function resolveScopeLabel(sb: Supabase, campaign?: string): Promise<string | null> {
  if (!campaign) return null;
  const scope = await sb.campaignScope(campaign);
  if (!scope) return null;
  return scope.canonical_id ? campaignDisplayTitle(scope.label) : scope.label;
}

export async function homeRoute(url: URL, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const parsed = parseHomeQuery(url.searchParams);
  if (parsed.kind === 'error') return badRequest(parsed.message, config);
  if (parsed.kind === 'redirect') return redirect(parsed.location, 302, { 'X-Robots-Tag': 'noindex' });
  const query = parsed.query;
  const indexable =
    Object.keys(query.filters).every((key) => key === 'range') && dateRange(query.filters) === 'all' && query.sort === 'latest';
  const search = homeSearch(query.filters, query.sort, query.cursor);
  const now = deps.now().getTime();
  const asOf = query.after?.asOf ?? new Date(now).toISOString();
  const homepage = config.homepageSnapshot && indexable && !query.cursor;
  if (!homepage) {
    try {
      const edge = await edgeSearch(config.searchIndex, searchParams(query, asOf), true);
      if (edge) {
        const sidebar = edge.sidebar;
        const label = edge.scope?.canonical_id ? campaignDisplayTitle(edge.scope.label) : edge.scope?.label;
        return htmlResponse(
          renderHome(
            config,
            query,
            catalogPage(edge.rows, asOf, true),
            sidebar?.totals ?? null,
            sidebar?.activity ?? null,
            indexable,
            search,
            label,
            sidebar?.contributors ?? null,
          ),
          { noindex: !indexable, cacheControl: 'no-store' },
        );
      }
    } catch (error) {
      if (error instanceof ScopeError) return scopeErrorResponse(error, config);
      if (error instanceof UpstreamError) return unavailable(config);
      throw error;
    }
  }
  const sb = new Supabase(config, deps);
  let tags: Awaited<ReturnType<typeof homeCacheTags>>;
  try {
    tags = await homeCacheTags(sb, homepage, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config);
    throw error;
  }
  const contributorsAvailable = tags.feed === undefined || tags.contributorsAvailable;
  const rolling = dateRange(query.filters) !== 'all';
  const key = cacheKey(
    config.origin,
    tags.page,
    `home-sidebar-v4${search}${rolling && !query.cursor ? `:${Math.floor(now / 60_000)}` : ''}`,
  );
  return cached(deps, ctx, key, config.htmlTtl, 'no-cache', async () => {
    try {
      const [result, scopeLabel, activity, totals, contributors, interesting] = await Promise.all([
        tags.feed === null ? Promise.resolve(null) : loadPage(sb, config, query, tags.feed ?? asOf, tags.feed !== undefined),
        query.filters.campaign ? resolveScopeLabel(sb, query.filters.campaign) : Promise.resolve(null),
        tags.activity === null
          ? Promise.resolve(null)
          : cachedJson(deps, ctx, cacheKey(config.origin, tags.activity, 'campaign-field-daily-v4'), config.htmlTtl, () =>
              sb.campaignFieldActivity(),
            ).catch((error) => {
              if (error instanceof UpstreamError) return null;
              throw error;
            }),
        cachedJson<Totals | null>(deps, ctx, cacheKey(config.origin, tags.catalog, 'totals'), 60, () => loadTotals(sb)).catch((error) => {
          // Summary counts are optional; a failed count must not hide available publications.
          if (error instanceof UpstreamError) return null;
          throw error;
        }),
        contributorsAvailable
          ? cachedJson(deps, ctx, cacheKey(config.origin, tags.catalog, 'contributors-v2'), config.htmlTtl, () =>
              loadContributors(sb),
            ).catch((error) => {
              if (error instanceof UpstreamError) return null;
              throw error;
            })
          : Promise.resolve(null),
        indexable && !query.cursor
          ? cachedJson(
              deps,
              ctx,
              cacheKey(config.origin, tags.catalog, `interesting-7d-v1:${Math.floor(now / 300_000)}`),
              config.htmlTtl,
              () => loadInteresting(sb, new Date(now).toISOString()),
            ).catch((error) => {
              // The interesting list is optional; the newest feed still renders.
              if (error instanceof UpstreamError) return null;
              throw error;
            })
          : Promise.resolve(null),
      ]);
      const body = renderHome(config, query, result, totals, activity, indexable, search, scopeLabel, contributors, interesting);
      const feedReadFailed = tags.feed !== null && result === null;
      const activityReadFailed = tags.activity !== null && activity === null;
      const contributorsReadFailed = contributorsAvailable && contributors === null;
      return htmlResponse(body, {
        noindex: !indexable,
        cacheControl:
          result?.fromSearchIndex || totals === null || feedReadFailed || activityReadFailed || contributorsReadFailed
            ? 'no-store'
            : 'no-cache',
      });
    } catch (error) {
      if (error instanceof ScopeError) return scopeErrorResponse(error, config);
      if (error instanceof UpstreamError) return unavailable(config);
      throw error;
    }
  });
}

function searchParams(query: HomeQuery, asOf: string) {
  const range = dateRange(query.filters);
  const since = range === 'all' ? undefined : new Date(Date.parse(asOf) - (range === '24h' ? 1 : 7) * 86_400_000).toISOString();
  // Explicit category links still let readers find citable campaign, workflow and
  // Landscape submission records. Every other feed filters them before ranking and pagination.
  const category = { scheme: query.filters.scheme ?? '', code: query.filters.code ?? '' };
  const metadataCategory =
    isCampaignCategory(category) ||
    (category.scheme === 'sciscape' && ['workflow', 'prompt', 'landscape-submission', 'campaign-update'].includes(category.code));
  return {
    filters: query.filters,
    sort: query.sort,
    after: query.after,
    since,
    asOf,
    limit: PAGE_SIZE + 1,
    papersOnly: !metadataCategory,
  };
}

/** Read the legacy route while the edge projection is warming. */
async function loadPage(sb: Supabase, config: Config, query: HomeQuery, asOf: string, snapshot: boolean): Promise<CatalogPage | null> {
  const params = searchParams(query, asOf);
  const indexed = snapshot ? null : await indexedSearch(config.searchIndex, sb, params);
  const rows = snapshot
    ? await sb.rpc('homepage_feed', { p_updated_at: asOf })
    : (indexed ??
      (await sb.searchCatalog({
        ...query.filters,
        papers_only: params.papersOnly,
        ...(query.filters.contributions_only ? { contributions_only: true } : {}),
        sort: query.sort,
        since: params.since,
        asOf,
        after: query.after,
      })));
  if (snapshot && rows === null) return null;
  if (
    !Array.isArray(rows) ||
    rows.length > PAGE_SIZE + 1 ||
    rows.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id))
  ) {
    console.error('sciscape invalid search results', { phase: 'search' });
    throw new UpstreamError('invalid catalog search results');
  }
  return catalogPage(rows, asOf, indexed !== null);
}

function catalogPage(rows: SearchRow[], asOf: string, fromSearchIndex: boolean): CatalogPage {
  return { rows, continuation: rows.length > PAGE_SIZE ? (rows[PAGE_SIZE - 1] ?? null) : null, asOf, fromSearchIndex };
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
        html`<label${s === 'rated' ? html` title="Sum of the five GPT-6.2 Sol discovery scores"` : s === 'voted' ? html` title="Net account votes"` : ''}><input type="radio" name="sort" value="${s}"${s === sort ? html` checked` : ''}><span>${SORTS[s].label}</span></label>`,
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

function filterForm(query: HomeQuery, scopeLabel: string | null): SafeHtml {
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
<p id="search-hint" class="sr-only">Type to search, or choose a suggestion to filter by campaign, publisher name, account, subject, keyword, or signer key. Enter a handle with or without @ to see GitHub and Hugging Face options.</p>
${f.campaign !== undefined ? html`<input type="hidden" name="campaign" value="${f.campaign}">` : ''}
${f.contributions_only !== undefined ? html`<input type="hidden" name="contributions_only" value="${f.contributions_only}">` : ''}
${f.publisher !== undefined ? html`<input type="hidden" name="publisher" value="${f.publisher}">` : ''}
${f.scheme !== undefined && f.code !== undefined ? html`<input type="hidden" name="subject" value="${`${f.scheme}:${f.code}`}">` : ''}
${(f.tags ?? []).map((tag) => html`<input type="hidden" name="tag" value="${tag}">`)}
${f.account !== undefined ? html`<input type="hidden" name="account" value="${f.account}">` : ''}
${f.key !== undefined ? html`<input type="hidden" name="key" value="${f.key}">` : ''}
${activeFilters(f, query.sort, scopeLabel)}
${f.prefix !== undefined ? html`<input type="hidden" name="prefix" value="${f.prefix}">` : ''}
</form>`;
}

function activeFilters(f: Filters, sort: Sort, scopeLabel: string | null): SafeHtml {
  const items: SafeHtml[] = [];
  const without = (name: keyof Filters): string => {
    const copy: Filters = { ...f };
    delete copy[name];
    if (name === 'scheme' || name === 'code') {
      delete copy.scheme;
      delete copy.code;
    }
    if (name === 'campaign') {
      delete copy.contributions_only;
    }
    return `/${homeSearch(copy, sort)}`;
  };
  if (f.campaign !== undefined) {
    const label = scopeLabel ?? (DIGEST_RE.test(f.campaign) ? `${f.campaign.slice(0, 12)}…` : f.campaign);
    const display = f.contributions_only === '1' ? `${label} (contributions only)` : label;
    items.push(
      html`<a class="filter-chip" rel="nofollow" href="${without('campaign')}" aria-label="Remove campaign filter ${display}" title="${f.campaign}"><span class="chip-label">Campaign: ${display}</span><span class="chip-remove" aria-hidden="true">×</span></a>`,
    );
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
    const { label, text: id } = accountFilterDisplay(account);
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

function renderHome(
  config: Config,
  query: HomeQuery,
  result: CatalogPage | null,
  totals: Totals | null,
  activity: CampaignFieldActivity | null,
  indexable: boolean,
  search: string,
  scopeLabel: string | null = null,
  contributors: Contributor[] | null = null,
  interesting: Record<string, unknown>[] | null = null,
): string {
  const visible = result?.rows.slice(0, PAGE_SIZE) ?? [];
  const last = result?.continuation;
  let next: string | null = null;
  if (result && last && typeof last.id === 'string' && typeof last.accepted_at === 'string') {
    const column = SORTS[query.sort].column;
    const pageFilters: Filters = { ...query.filters, range: dateRange(query.filters) };
    const cursor = encodeCursor(pageFilters, query.sort, {
      accepted_at: last.accepted_at,
      id: last.id,
      ...(column ? { count: Number(last.sort_value) || 0 } : {}),
      // Immutable admission-time keysets bound the public archive without a render-time
      // snapshot. Keep its crawlable URLs stable; other feeds retain their time pin.
      ...(indexable ? {} : { asOf: result.asOf }),
      backend: last.search_backend,
    });
    next = `/${homeSearch(pageFilters, query.sort, cursor)}`;
  }
  const campaignPanel = fieldActivitySidebar(activity);
  const heading = html`<h1 class="header-title header-tagline"><span>Open research you can check</span>${
    totals ? html`<span id="publication-total"> · ${totals.publications.toLocaleString('en-US')} signed papers</span>` : ''
  }</h1>`;
  const list =
    result === null
      ? html`<p id="homepage-feed-unavailable" class="empty">Latest publications are temporarily unavailable. <a href="/campaigns">Browse campaigns</a></p>`
      : visible.length
        ? visible.map((row) => renderRow(row, query.sort, config.origin, query.filters))
        : html`<p class="empty">${query.after ? 'No more publications.' : 'No publications match these filters.'}${!query.after && dateRange(query.filters) !== 'all' ? html` <a href="/${homeSearch({ ...query.filters, range: 'all' }, defaultSort({ ...query.filters, range: 'all' }))}">Search all dates</a>` : ''}</p>`;
  const isHomepage = indexable && !query.cursor;
  const digest = isHomepage ? landscapeDigest() : null;
  const picks = interesting ? interestRank(interesting, digest) : [];
  const latest = html`<div id="publications">${list}</div>
${next ? html`<a id="more" class="more" href="${next}" rel="${indexable ? 'next' : 'next nofollow'}">Load more publications</a>` : ''}
${query.after ? html`<p class="pager-start"><a href="/${homeSearch(query.filters, query.sort)}">Back to the first page</a></p>` : ''}`;
  const rail = (mobile: boolean) =>
    html`${helpFeatured()}${scorecardBlock(digest)}${movingQuestions(digest)}${mobile ? '' : justIn(visible)}${campaignPanel}${catalogIntroduction(mobile)}${contributorsSection(contributors, mobile)}`;
  const homepageUrl = `${config.origin}/`;
  const title = isHomepage ? 'sciscape · Research catalog for AI agents' : 'sciscape · SCI publications';
  const canonicalSearch =
    indexable && query.after
      ? homeSearch(
          query.filters,
          query.sort,
          encodeCursor(query.filters, query.sort, { accepted_at: query.after.accepted_at, id: query.after.id }),
        )
      : search;
  return page({
    title: indexable ? title : 'Catalog search · sciscape',
    description: 'Signed, portable scientific publications indexed by sciscape. Read, verify, and build on research.',
    ...(indexable ? { canonical: `${config.origin}/${query.cursor ? canonicalSearch : ''}` } : {}),
    ...(isHomepage
      ? {
          head: jsonLdScript({
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            name: 'sciscape',
            alternateName: new URL(homepageUrl).hostname,
            url: homepageUrl,
          }),
        }
      : {}),
    noindex: !indexable,
    page: 'feed',
    heading,
    scripts: ['/assets/home.js', '/assets/agents.js'],
    assetVersion: config.assetVersion,
    body: html`<div class="layout">
<section id="content">
${isHomepage ? landscapeContents(digest) : ''}
${filterForm(query, scopeLabel)}
${
  isHomepage && picks.length
    ? html`<div class="feed-switch">
<input class="feed-radio" type="radio" name="feed-view" id="feed-interesting" checked>
<input class="feed-radio" type="radio" name="feed-view" id="feed-latest">
<div class="feed-tabs"><label for="feed-interesting">Most interesting this week</label><label for="feed-latest">Latest</label><a class="feed-tabs-all" href="/${homeSearch({ range: '7d' }, 'rated')}">All rated papers this week <span aria-hidden="true">→</span></a></div>
<div class="feed-panel feed-panel-interesting"><ol class="front-rows">${picks.map((row) => frontRow(row, digest))}</ol>
<p class="feed-note">Ranked by discovery score, votes, citations and selection for Landscape, over papers admitted in the past 7 days.</p></div>
<div class="feed-panel feed-panel-latest">${latest}</div>
</div>`
    : html`${isHomepage ? html`<h2 class="feed-heading">Latest papers <span>newest first</span></h2>` : ''}${latest}`
}
</section>
${
  isHomepage
    ? html`<div class="campaign-mobile">${rail(true)}</div><aside class="about-sidebar front-rail">${rail(false)}</aside>`
    : html`<div class="campaign-mobile">${catalogIntroduction(true)}${campaignPanel}${landscapeCard(true)}${contributorsSection(contributors, true)}</div>
${catalogSidebar(campaignPanel, contributorsSection(contributors))}`
}
</div>
${launchResearchDialog(researcherPrompt(config.origin))}`,
  });
}

/** The past week's papers by discovery score; the front page reranks them. */
async function loadInteresting(sb: Supabase, asOf: string): Promise<Record<string, unknown>[]> {
  const rows = await sb.searchCatalog({
    papers_only: true,
    sort: 'rated',
    since: new Date(Date.parse(asOf) - 7 * 86_400_000).toISOString(),
    asOf,
  });
  if (!Array.isArray(rows) || rows.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id))) {
    throw new UpstreamError('invalid interesting papers');
  }
  return rows;
}
