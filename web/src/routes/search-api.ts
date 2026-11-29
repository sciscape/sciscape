/** `GET /api/search`: JSON catalog search with optional campaign/field scoping and match reasons. */
import { dateRange, encodeCursor, type Filters, PAGE_SIZE, parseApiSearchQuery, SORTS } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { asMatchReasons } from '../shared/campaign-scope.ts';
import { DIGEST_RE } from '../shared/ids.ts';
import { ScopeError, Supabase, UpstreamError } from '../supabase.ts';

const READ = ['GET', 'HEAD'] as const;

export async function searchApiRoute(request: Request, url: URL, config: () => Config, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);

  const parsed = parseApiSearchQuery(url.searchParams);
  if (parsed.kind === 'error') {
    return jsonError(400, 'invalid_query', parsed.message);
  }
  const { filters, sort, after } = parsed.query;
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  const range = dateRange(filters);
  const asOf = after?.asOf ?? deps.now().toISOString();
  const since = range === 'all' ? undefined : new Date(Date.parse(asOf) - (range === '24h' ? 1 : 7) * 86_400_000).toISOString();

  try {
    let scope: Record<string, unknown> = { type: 'catalog', campaign: null, label: 'All publications', contributions_only: false };
    if (filters.campaign) {
      if (DIGEST_RE.test(filters.campaign)) {
        const info = await sb.campaignInfo(filters.campaign, { limit: 1 });
        if (!info) return jsonError(404, 'not_found', 'Unknown campaign scope.');
        scope = {
          type: 'campaign',
          campaign: filters.campaign,
          canonical_id: info.canonical_id,
          label: campaignDisplayTitle(info.canonical_title || info.title),
          contributions_only: filters.contributions_only === '1',
        };
      } else {
        const fields = await sb.campaignFields();
        const field = fields.find((f) => f.slug === filters.campaign);
        if (!field) return jsonError(404, 'not_found', 'Unknown campaign field scope.');
        scope = {
          type: 'field',
          campaign: field.slug,
          canonical_id: null,
          label: field.name,
          contributions_only: filters.contributions_only === '1',
        };
      }
    }

    const raw = await sb.searchCatalog({
      ...filters,
      contributions_only: filters.contributions_only === '1',
      sort,
      since,
      asOf,
      after,
    });
    if (
      !Array.isArray(raw) ||
      raw.length > PAGE_SIZE + 1 ||
      raw.some((row) => !row || typeof row.id !== 'string' || !DIGEST_RE.test(row.id))
    ) {
      throw new UpstreamError('invalid catalog search results');
    }

    const visible = raw.slice(0, PAGE_SIZE) as Record<string, unknown>[];
    const continuation = raw.length > PAGE_SIZE ? (raw[PAGE_SIZE - 1] as Record<string, unknown>) : null;
    let nextCursor: string | null = null;
    if (continuation && typeof continuation.id === 'string' && typeof continuation.accepted_at === 'string') {
      const column = SORTS[sort].column;
      const pageFilters: Filters = { ...filters, range };
      nextCursor = encodeCursor(pageFilters, sort, {
        accepted_at: continuation.accepted_at,
        id: continuation.id,
        ...(column ? { count: Number(continuation.sort_value) || 0 } : {}),
        asOf,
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
          ...(filters.account ? { account: filters.account } : {}),
          ...(filters.publisher ? { publisher: filters.publisher } : {}),
          ...(filters.key ? { key: filters.key } : {}),
          ...(filters.prefix ? { prefix: filters.prefix } : {}),
        },
        results,
        next_cursor: nextCursor,
      },
      200,
      'no-store',
    );
  } catch (error) {
    if (error instanceof ScopeError) {
      return jsonError(error.httpStatus, error.code, error.message);
    }
    if (error instanceof UpstreamError) {
      return serviceUnavailable('Search temporarily unavailable');
    }
    throw error;
  }
}
