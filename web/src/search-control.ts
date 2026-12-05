/** Independently refresh the visibility policy and the smaller campaign graph. */
import type { Config } from './env.ts';
import type { SearchDatabase } from './search-index.ts';

export const MODERATION_MAX_AGE_MS = 5 * 60_000;
export const CLOCK_TOLERANCE_MS = 1000;
const POLICY_KINDS = ['publication', 'key', 'revoked', 'source', 'source_host'];

export async function fetchSearchFeed(config: Config, fetcher: typeof fetch, query: URLSearchParams, body?: string): Promise<unknown> {
  const url = new URL('/functions/v1/search-index-sync', config.supabaseUrl);
  url.search = query.toString();
  const response = await fetcher(url, {
    method: 'POST',
    headers: {
      apikey: config.anonKey,
      'content-type': 'application/json',
      'x-sciscape-gateway-secret': config.gatewaySecret,
    },
    body,
    signal: AbortSignal.timeout(12_000),
    redirect: 'manual',
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Search index feed returned ${response.status}`);
  }
  return response.json();
}

export async function syncSearchModeration(db: SearchDatabase, config: Config, fetcher: typeof fetch): Promise<void> {
  const data = (await fetchSearchFeed(config, fetcher, new URLSearchParams({ moderation: '1' }))) as {
    observed_at?: number;
    rules?: [string, string][];
  } | null;
  if (
    !data ||
    typeof data.observed_at !== 'number' ||
    !Number.isSafeInteger(data.observed_at) ||
    data.observed_at <= 0 ||
    data.observed_at > Date.now() + CLOCK_TOLERANCE_MS ||
    !Array.isArray(data.rules) ||
    data.rules.some(
      (rule) => !Array.isArray(rule) || rule.length !== 2 || !POLICY_KINDS.includes(rule[0]) || typeof rule[1] !== 'string' || !rule[1],
    )
  ) {
    throw new Error('Invalid search moderation snapshot');
  }
  // The feed orders (kind, value). A matching digest needs only a heartbeat.
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data.rules))));
  const digest = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const heartbeat = await db
    .prepare(`UPDATE search_edge_state SET policy_observed_at = ?
      WHERE singleton = 1 AND policy_observed_at < ? AND policy_digest = ? RETURNING singleton`)
    .bind(data.observed_at, data.observed_at, digest)
    .first();
  if (heartbeat) return;
  const token = crypto.randomUUID();
  const chunks: string[] = [];
  for (let offset = 0; offset < data.rules.length; offset += 50) {
    chunks.push(JSON.stringify(data.rules.slice(offset, offset + 50)));
  }
  await db.batch([
    db
      .prepare(`UPDATE search_edge_state SET policy_observed_at = ?, policy_token = ?, policy_digest = ?
        WHERE singleton = 1 AND policy_observed_at < ?`)
      .bind(data.observed_at, token, digest, data.observed_at),
    db.prepare('DELETE FROM search_blocks WHERE (SELECT policy_token FROM search_edge_state WHERE singleton = 1) = ?').bind(token),
    ...chunks.map((chunk) =>
      db
        .prepare(`INSERT OR IGNORE INTO search_blocks(kind, value)
      SELECT value ->> '$[0]', value ->> '$[1]' FROM json_each(?)
      WHERE (SELECT policy_token FROM search_edge_state WHERE singleton = 1) = ?`)
        .bind(chunk, token),
    ),
  ]);
}

export async function syncSearchGraph(
  db: SearchDatabase,
  config: Config,
  fetcher: typeof fetch,
  lease: string,
  started: number,
): Promise<void> {
  const data = await fetchSearchFeed(config, fetcher, new URLSearchParams({ graph: '1' }));
  if (
    !data ||
    typeof data !== 'object' ||
    !('campaigns' in data) ||
    !Array.isArray(data.campaigns) ||
    !('fields' in data) ||
    !Array.isArray(data.fields) ||
    !('children' in data) ||
    !Array.isArray(data.children) ||
    !('placements' in data) ||
    !Array.isArray(data.placements) ||
    !('max_charters' in data) ||
    typeof data.max_charters !== 'number'
  ) {
    throw new Error('Invalid search campaign graph');
  }
  await db
    .prepare('UPDATE search_edge_state SET graph = ?, graph_refreshed_at = ? WHERE (SELECT lease FROM search_sync WHERE singleton = 1) = ?')
    .bind(JSON.stringify(data), started, lease)
    .first();
}
