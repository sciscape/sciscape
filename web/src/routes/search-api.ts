/** `GET /api/search`: JSON catalog search with optional campaign/field scoping and match reasons. */

import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import { dateRange, encodeCursor, type Filters, PAGE_SIZE, parseApiSearchQuery, SORTS } from '../cursor.ts';
import { edgeSearch } from '../edge-search.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { indexedSearch, type SearchRow } from '../search-index.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { asMatchReasons } from '../shared/campaign-scope.ts';
import { DIGEST_RE } from '../shared/ids.ts';
import { ScopeError, Supabase, UpstreamError } from '../supabase.ts';

const READ = ['GET', 'HEAD'] as const;
const SEARCH_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';

function formatSearchResponse(
  cfg: Config,
  filters: Filters,
  sort: keyof typeof SORTS,
  range: string,
  pageSize: number,
  asOf: string,
  scope: Record<string, unknown>,
  raw: unknown,
): Response {
  if (
    !Array.isArray(raw) ||
    raw.length > PAGE_SIZE + 1 ||
    raw.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id))
  ) {
    throw new UpstreamError('invalid catalog search results');
  }

  const visible = raw.slice(0, pageSize) as Record<string, unknown>[];
  const continuation = raw.length > pageSize ? (raw[pageSize - 1] as SearchRow) : null;
  let nextCursor: string | null = null;
  if (continuation && typeof continuation.id === 'string' && typeof continuation.accepted_at === 'string') {
    const column = SORTS[sort].column;
    const pageFilters: Filters = { ...filters, range: range as 'all' | '24h' | '7d' };
    nextCursor = encodeCursor(pageFilters, sort, {
      accepted_at: continuation.accepted_at,
      id: continuation.id,
      ...(column ? { count: Number(continuation.sort_value) || 0 } : {}),
      asOf,
      backend: continuation.search_backend,
    });
  }

  const results = visible.map((row) => {
    const reasons = asMatchReasons(row.match_reasons);
    return {
      id: row.id,
      title: row.title,
      abstract: row.abstract,
      categories: row.categories,
      keywords: row.keywords,
      accepted_at: row.accepted_at,
      proven_at: row.proven_at ?? null,
      public_key: row.public_key,
      admission_accounts: row.admission_accounts,
      current_accounts: row.current_accounts,
      publisher_names: row.publisher_names,
      revoked: row.revoked === true,
      descriptors: row.descriptors,
      citing_publications: Number(row.citing_publications) || 0,
      upvotes: Number(row.upvotes) || 0,
      downvotes: Number(row.downvotes) || 0,
      publication_url: `${cfg.origin}/p/${String(row.id)}`,
      ...(reasons ? { match_reasons: reasons } : {}),
    };
  });

  return jsonResponse(
    {
      scope,
      query: {
        q: filters.q ?? null,
        sort,
        range,
        ...(filters.scheme && filters.code ? { subject: `${filters.scheme}:${filters.code}` } : {}),
        ...(filters.tags?.length ? { tags: filters.tags } : {}),
        ...(filters.contributor ? { contributor: filters.contributor } : {}),
        ...(filters.account ? { account: filters.account } : {}),
        ...(filters.publisher ? { publisher: filters.publisher } : {}),
        ...(filters.key ? { key: filters.key } : {}),
        ...(filters.prefix ? { prefix: filters.prefix } : {}),
      },
      results,
      next_cursor: nextCursor,
    },
    200,
    SEARCH_CACHE_CONTROL,
  );
}

function handleSearchError(error: unknown, filters: Filters): Response {
  if (error instanceof ScopeError) {
    if (error.httpStatus === 404 && filters.campaign) {
      return jsonError(404, 'not_found', DIGEST_RE.test(filters.campaign) ? 'Unknown campaign scope.' : 'Unknown campaign field scope.');
    }
    return jsonError(error.httpStatus, error.code, error.message);
  }
  if (error instanceof UpstreamError) {
    return serviceUnavailable('Search temporarily unavailable');
  }
  throw error;
}

export async function searchApiRoute(
  request: Request,
  url: URL,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);

  const params = new URLSearchParams(url.searchParams);
  const limits = params.getAll('limit');
  const rawLimit = limits[0] ?? String(PAGE_SIZE);
  const pageSize = Number(rawLimit);
  if (limits.length > 1 || !/^[1-9][0-9]?$/.test(rawLimit) || pageSize > PAGE_SIZE) {
    return jsonError(400, 'invalid_limit', `Limit must be an integer from 1 to ${PAGE_SIZE}.`);
  }
  params.delete('limit');
  const parsed = parseApiSearchQuery(params);
  if (parsed.kind === 'error') {
    return jsonError(400, 'invalid_query', parsed.message);
  }
  const { filters, sort, after, cursor } = parsed.query;
  const cfg = config();
  const range = dateRange(filters);
  const nowMs = deps.now().getTime();
  const asOf = after?.asOf ?? new Date(nowMs).toISOString();
  const since = range === 'all' ? undefined : new Date(Date.parse(asOf) - (range === '24h' ? 1 : 7) * 86_400_000).toISOString();

  // Serve directly from D1 edge projection with zero Supabase calls when ready.
  if (cfg.searchIndex) {
    try {
      const edge = await edgeSearch(cfg.searchIndex, { filters, sort, after, asOf, since, limit: pageSize + 1 });
      if (edge) {
        let scope: Record<string, unknown> = { type: 'catalog', campaign: null, label: 'All publications', contributions_only: false };
        if (filters.campaign) {
          const info = edge.scope;
          if (!info) {
            return jsonError(
              404,
              'not_found',
              DIGEST_RE.test(filters.campaign) ? 'Unknown campaign scope.' : 'Unknown campaign field scope.',
            );
          }
          scope = {
            type: info.canonical_id ? 'campaign' : 'field',
            campaign: filters.campaign,
            canonical_id: info.canonical_id,
            label: info.canonical_id ? campaignDisplayTitle(info.label) : info.label,
            contributions_only: filters.contributions_only === '1',
          };
        }
        return formatSearchResponse(cfg, filters, sort, range, pageSize, asOf, scope, edge.rows);
      }
    } catch (error) {
      return handleSearchError(error, filters);
    }
  }

  // Fallback path (when D1 edge projection is unavailable or warming): edge-cache Postgres-backed results.
  const sb = new Supabase(cfg, deps);
  const canUseLegacyD1 = Boolean(
    cfg.searchIndex &&
      filters.q &&
      !filters.campaign &&
      !filters.contributor &&
      !filters.account &&
      !filters.publisher &&
      (sort === 'latest' || sort === 'relevance'),
  );
  let tag: string | null = null;
  if (deps.cache && !canUseLegacyD1) {
    try {
      tag = await cacheTag(sb);
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Search temporarily unavailable');
      throw error;
    }
  }

  const produce = async (): Promise<Response> => {
    try {
      let scope: Record<string, unknown> = { type: 'catalog', campaign: null, label: 'All publications', contributions_only: false };
      if (filters.campaign) {
        const campaignScope = filters.campaign;
        const info =
          tag === null
            ? await sb.campaignScope(campaignScope)
            : await cachedJson(deps, ctx, cacheKey(cfg.origin, tag, `campaign-scope:${campaignScope}`), cfg.htmlTtl, () =>
                sb.campaignScope(campaignScope),
              );
        if (!info) {
          return jsonError(404, 'not_found', DIGEST_RE.test(campaignScope) ? 'Unknown campaign scope.' : 'Unknown campaign field scope.');
        }
        scope = {
          type: info.canonical_id ? 'campaign' : 'field',
          campaign: campaignScope,
          canonical_id: info.canonical_id,
          label: info.canonical_id ? campaignDisplayTitle(info.label) : info.label,
          contributions_only: filters.contributions_only === '1',
        };
      }

      const raw =
        (await indexedSearch(cfg.searchIndex, sb, { filters, sort, after, asOf, since, limit: pageSize + 1 })) ??
        (await sb.searchCatalog({
          ...filters,
          contributions_only: filters.contributions_only === '1',
          sort,
          since,
          asOf,
          after,
        }));
      return formatSearchResponse(cfg, filters, sort, range, pageSize, asOf, scope, raw);
    } catch (error) {
      return handleSearchError(error, filters);
    }
  };

  if (tag === null) return produce();
  const rolling = range !== 'all' && !cursor ? `:${Math.floor(nowMs / 60_000)}` : '';
  const key = cacheKey(cfg.origin, tag, `api-search-v1:${pageSize}:${sort}:${range}:${JSON.stringify(filters)}:${cursor ?? ''}${rolling}`);
  return cached(deps, ctx, key, 60, SEARCH_CACHE_CONTROL, produce);
}
