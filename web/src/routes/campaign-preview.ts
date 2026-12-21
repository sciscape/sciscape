/** Small, read-only previews backed by the existing visible catalog and citation query. */
import { cached, cacheKey, cacheTag } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { DIGEST_RE, isDigest } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { isCampaign } from './campaigns.ts';

const PREVIEW_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';

export async function campaignPreviewRoute(
  request: Request,
  id: string,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Invalid campaign identifier');
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  const produce = async (): Promise<Response> => {
    try {
      const [campaign] = await sb.catalog('publications', [
        ['select', 'id,categories,revoked'],
        ['id', `eq.${id}`],
        ['limit', '1'],
      ]);
      if (!campaign || !isCampaign(campaign)) return jsonError(404, 'not_found', 'Campaign unavailable');
      const rows = await sb.campaignMemberPapers(id, 6, null);
      return jsonResponse(
        {
          papers: rows
            .slice(0, 5)
            .filter((row) => isDigest(row.id))
            .map((row) => ({
              id: row.id,
              title: String(row.title),
              abstract: typeof row.abstract === 'string' ? row.abstract.slice(0, 480) : '',
              membership: [
                ...(Array.isArray(row.included_by) && row.included_by.length ? ['included'] : []),
                ...(Array.isArray(row.contributes_to) && row.contributes_to.length ? ['contributed'] : []),
              ],
            })),
          has_more: rows.length > 5,
        },
        200,
        PREVIEW_CACHE_CONTROL,
      );
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Campaign preview temporarily unavailable');
      throw error;
    }
  };
  if (!deps.cache) return produce();
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Campaign preview temporarily unavailable');
    throw error;
  }
  return cached(deps, ctx, cacheKey(cfg.origin, tag, `api-campaign-preview:${id}`), 60, PREVIEW_CACHE_CONTROL, produce);
}
