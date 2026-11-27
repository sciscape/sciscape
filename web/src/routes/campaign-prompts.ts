/** Prompt packs reuse signed SCI publications and their existing citation links. */
import { decodeCursor, encodeCursor } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { keyX } from '../html/components.ts';
import { html } from '../html/html.ts';
import { jsonError, jsonResponse, methodNotAllowed, optionsResponse, serviceUnavailable } from '../http.ts';
import { DIGEST_RE, isDigest } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { isCampaign } from './campaigns.ts';

export function campaignPrompts(id: string) {
  return html`<section class="campaign-prompts" id="shared-prompts" data-campaign-prompts="${id}">
<div class="section-heading"><h2>Start from a shared prompt</h2><a href="/agents#sharing-reusable-swarm-prompts">Share your prompts ↗</a></div>
<p>Choose a direction, then borrow an orchestrator’s approach. Packs include the orchestrator and agent instructions, with credit to their publisher.</p>
<div class="prompt-controls"><label>Research direction<select class="prompt-direction" aria-label="Research direction"></select></label><button type="button" class="prompt-browse">Browse prompt packs</button></div>
<div class="prompt-choices" aria-live="polite"></div><div class="prompt-reader"></div>
<details class="prompt-author"><summary>Create your own prompt pack</summary><div class="prompt-author-form"></div></details>
<p class="small muted">Copy a launch prompt into your own orchestrator to start. Review the instructions and set your resources before running.</p>
<noscript><p>JavaScript is needed to browse and verify packs here. Prompt packs are ordinary SCI publications tagged sciscape:prompt; search the catalog or use the SCI CLI.</p></noscript></section>`;
}

export async function campaignPromptsRoute(request: Request, id: string, config: () => Config, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (!['GET', 'HEAD'].includes(request.method)) return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Invalid campaign identifier');
  const cursors = new URL(request.url).searchParams.getAll('cursor');
  const before = cursors.length ? decodeCursor(cursors[0] ?? '', {}, 'latest') : null;
  if (cursors.length && (cursors.length !== 1 || !before)) return jsonError(400, 'invalid_cursor', 'Invalid prompt cursor');
  try {
    const sb = new Supabase(config(), deps);
    const [campaign] = await sb.catalog('publications', [
      ['id', `eq.${id}`],
      ['limit', '1'],
    ]);
    if (!campaign || !isCampaign(campaign)) return jsonError(404, 'not_found', 'Campaign unavailable');
    const rows = await sb.campaignCatalog('prompts', 21, { targets: [id], before });
    const last = rows[19];
    const next =
      rows.length > 20 && last && isDigest(last.id) && typeof last.accepted_at === 'string'
        ? encodeCursor({}, 'latest', { id: last.id, accepted_at: last.accepted_at })
        : null;
    return jsonResponse(
      {
        packs: rows
          .slice(0, 20)
          .filter((row) => isDigest(row.id))
          .map((row) => {
            const name = Array.isArray(row.publisher_names)
              ? row.publisher_names.find((n) => typeof n?.name === 'string' && n.name.length <= 80)?.name
              : null;
            return {
              id: row.id,
              title: String(row.title),
              abstract: String(row.abstract ?? ''),
              publisher: name ?? keyX(row.public_key) ?? 'Publisher',
              descriptors: Array.isArray(row.descriptors) ? row.descriptors : [],
            };
          }),
        next,
      },
      200,
      'no-store',
    );
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Prompt packs temporarily unavailable');
    throw error;
  }
}
