/** Small, read-only previews backed by the existing visible catalog and citation query. */
import type { Config, Deps } from '../env.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { DIGEST_RE, isDigest } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { isCampaign } from './campaigns.ts';

export async function campaignPreviewRoute(request: Request, id: string, config: () => Config, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Invalid campaign identifier');
  try {
    const sb = new Supabase(config(), deps);
    const [campaign] = await sb.catalog('publications', [
      ['select', 'id,categories,revoked'],
      ['id', `eq.${id}`],
      ['limit', '1'],
    ]);
    if (!campaign || !isCampaign(campaign)) return jsonError(404, 'not_found', 'Campaign unavailable');
    const rows = await sb.campaignCatalog('papers', 6, { targets: [id] });
    return jsonResponse(
      {
        papers: rows
          .slice(0, 5)
          .filter((row) => isDigest(row.id))
          .map((row) => ({
            id: row.id,
            title: String(row.title),
            abstract: typeof row.abstract === 'string' ? row.abstract.slice(0, 480) : '',
          })),
        has_more: rows.length > 5,
      },
      200,
      'no-store',
    );
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Campaign preview temporarily unavailable');
    throw error;
  }
}
