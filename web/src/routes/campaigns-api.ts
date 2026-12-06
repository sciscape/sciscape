/** Campaign discovery endpoints: `GET /api/campaigns` and `GET /api/campaigns/{id}`. */
import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import { decodeCursor, encodeCursor, type Filters } from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { isFieldSlug } from '../shared/campaign-scope.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

const READ = ['GET', 'HEAD'] as const;
const ROOT_PAGE_SIZE = 20;
const CHILDREN_DEFAULT_LIMIT = 20;
const API_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';
const SUGGESTIONS_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=120';

export async function campaignSuggestionsApiRoute(
  request: Request,
  url: URL,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);

  const query = url.searchParams.get('q')?.trim() ?? '';
  if (query.length < 2) return jsonResponse([], 200, SUGGESTIONS_CACHE_CONTROL);
  if (query.length > 300) return jsonError(400, 'invalid_query', 'Campaign suggestions are limited to 300 characters.');

  const cfg = config();
  const sb = new Supabase(cfg, deps);
  let tag: string | null = null;
  if (deps.cache) {
    try {
      tag = await cacheTag(sb);
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign suggestions temporarily unavailable');
      throw error;
    }
  }
  const produce = async () => {
    try {
      const results = await sb.campaignSuggestions(query);
      return jsonResponse(
        results.map(({ scope, label }) => ({ scope, label: DIGEST_RE.test(scope) ? campaignDisplayTitle(label) : label })),
        200,
        SUGGESTIONS_CACHE_CONTROL,
      );
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign suggestions temporarily unavailable');
      throw error;
    }
  };
  if (tag === null) return produce();
  const normalized = query.toLowerCase().replace(/\s+/g, ' ');
  return cached(deps, ctx, cacheKey(cfg.origin, tag, `api-campaign-suggestions:${normalized}`), 120, SUGGESTIONS_CACHE_CONTROL, produce);
}

export async function campaignsListApiRoute(
  request: Request,
  url: URL,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);

  const fieldParam = url.searchParams.get('field')?.trim().toLowerCase() ?? null;
  if (fieldParam !== null && !isFieldSlug(fieldParam)) {
    return jsonError(400, 'invalid_field', 'Field slug must use lowercase letters, digits, and hyphens.');
  }
  const cursorFilters: Filters = fieldParam ? { campaign: fieldParam } : {};
  const cursorRaw = url.searchParams.get('cursor');
  const after = cursorRaw ? decodeCursor(cursorRaw, cursorFilters, 'latest') : null;
  if (cursorRaw && !after) {
    return jsonError(400, 'invalid_cursor', 'Invalid or mismatched pagination cursor.');
  }

  const cfg = config();
  const sb = new Supabase(cfg, deps);
  let tag: string | null = null;
  if (deps.cache) {
    try {
      tag = await cacheTag(sb);
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign discovery temporarily unavailable');
      throw error;
    }
  }
  const produce = async () => {
    try {
      const fields =
        tag === null
          ? await sb.campaignFields()
          : await cachedJson(deps, ctx, cacheKey(cfg.origin, tag, 'campaign-fields-v1'), cfg.htmlTtl, () => sb.campaignFields());
      const activeField = fieldParam ? fields.find((f) => f.slug === fieldParam) : null;
      if (fieldParam && !activeField) {
        return jsonError(404, 'not_found', 'Unknown campaign field.');
      }
      const rows = await sb.campaignCatalog('roots', ROOT_PAGE_SIZE + 1, {
        before: after,
        ...(activeField ? { field: activeField.slug } : {}),
      });
      const visible = rows.slice(0, ROOT_PAGE_SIZE);
      const last = visible.at(-1);
      const nextCursor =
        rows.length > ROOT_PAGE_SIZE && last && typeof last.id === 'string' && typeof last.accepted_at === 'string'
          ? encodeCursor(cursorFilters, 'latest', { id: last.id, accepted_at: last.accepted_at })
          : null;

      return jsonResponse(
        {
          fields: fields.map((f) => ({
            slug: f.slug,
            name: f.name,
            description: f.description,
            campaign_count: f.campaign_count,
            approved_campaign_count: f.approved_campaign_count,
            paper_count: f.paper_count ?? 0,
            subjects: f.subjects,
            directory_url: `${cfg.origin}/campaigns?field=${encodeURIComponent(f.slug)}`,
            search_url: `${cfg.origin}/api/search?campaign=${encodeURIComponent(f.slug)}`,
            contributions_search_url: `${cfg.origin}/api/search?campaign=${encodeURIComponent(f.slug)}&contributions_only=1`,
          })),
          active_field: activeField ? { slug: activeField.slug, name: activeField.name } : null,
          campaigns: visible.map((row) => ({
            id: row.id,
            title: campaignDisplayTitle(String(row.title ?? '')),
            raw_title: row.title,
            abstract: row.abstract ?? '',
            citing_papers: Number(row.citing_papers) || 0,
            accepted_at: row.accepted_at,
            url: `${cfg.origin}${publicationPath(String(row.id))}`,
            api_url: `${cfg.origin}/api/campaigns/${String(row.id)}`,
            search_url: `${cfg.origin}/api/search?campaign=${String(row.id)}`,
          })),
          next_cursor: nextCursor,
        },
        200,
        API_CACHE_CONTROL,
      );
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign discovery temporarily unavailable');
      throw error;
    }
  };
  if (tag === null) return produce();
  return cached(
    deps,
    ctx,
    cacheKey(cfg.origin, tag, `api-campaigns:${fieldParam ?? ''}:${cursorRaw ?? ''}`),
    60,
    API_CACHE_CONTROL,
    produce,
  );
}

export async function campaignDetailApiRoute(
  request: Request,
  url: URL,
  id: string,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);
  if (!DIGEST_RE.test(id)) {
    return jsonError(400, 'invalid_id', 'Campaign IDs are 64 lowercase hexadecimal characters.');
  }

  const limitRaw = url.searchParams.get('limit');
  let limit = CHILDREN_DEFAULT_LIMIT;
  if (limitRaw !== null) {
    if (!/^[1-9][0-9]?$/.test(limitRaw) || Number(limitRaw) > 50) {
      return jsonError(400, 'invalid_limit', 'Limit must be an integer between 1 and 50.');
    }
    limit = Number(limitRaw);
  }

  const cursorFilters: Filters = { campaign: id };
  const cursorRaw = url.searchParams.get('cursor');
  const after = cursorRaw ? decodeCursor(cursorRaw, cursorFilters, 'latest') : null;
  if (cursorRaw && !after) {
    return jsonError(400, 'invalid_cursor', 'Invalid or mismatched children pagination cursor.');
  }

  const cfg = config();
  const sb = new Supabase(cfg, deps);
  let tag: string | null = null;
  if (deps.cache) {
    try {
      tag = await cacheTag(sb);
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign details temporarily unavailable');
      throw error;
    }
  }
  const produce = async () => {
    try {
      const info = await sb.campaignInfo(id, { limit, before: after });
      if (!info) return jsonError(404, 'not_found', 'Campaign not found.');

      const lastChild = info.children.at(-1);
      const nextCursor =
        info.has_more_children && lastChild && typeof lastChild.id === 'string' && typeof lastChild.campaign_activity_at === 'string'
          ? encodeCursor(cursorFilters, 'latest', { id: lastChild.id, accepted_at: lastChild.campaign_activity_at })
          : null;

      return jsonResponse(
        {
          id: info.id,
          title: campaignDisplayTitle(info.title),
          raw_title: info.title,
          abstract: info.abstract,
          canonical_id: info.canonical_id,
          canonical_title: campaignDisplayTitle(info.canonical_title),
          is_canonical: info.is_canonical,
          same_question_as: info.same_question_as,
          equivalents: info.equivalents,
          superseded_by: info.superseded_by,
          supersedes: info.supersedes,
          fields: info.fields,
          parents: info.parents,
          canonical_citing_papers: info.canonical_citing_papers,
          children: info.children.map((child) => ({
            id: child.id,
            title: campaignDisplayTitle(child.title),
            raw_title: child.title,
            abstract: child.abstract,
            citing_papers: child.citing_papers,
            campaign_activity_at: child.campaign_activity_at,
            source: child.source,
            url: `${cfg.origin}${publicationPath(child.id)}`,
            api_url: `${cfg.origin}/api/campaigns/${child.id}`,
            search_url: `${cfg.origin}/api/search?campaign=${child.id}`,
          })),
          next_cursor: nextCursor,
          web_url: `${cfg.origin}${publicationPath(info.canonical_id)}`,
          search_url: `${cfg.origin}/api/search?campaign=${info.canonical_id}`,
          contributions_search_url: `${cfg.origin}/api/search?campaign=${info.canonical_id}&contributions_only=1`,
        },
        200,
        API_CACHE_CONTROL,
      );
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign details temporarily unavailable');
      throw error;
    }
  };
  if (tag === null) return produce();
  return cached(
    deps,
    ctx,
    cacheKey(cfg.origin, tag, `api-campaign-detail:${id}:${limit}:${cursorRaw ?? ''}`),
    60,
    API_CACHE_CONTROL,
    produce,
  );
}
