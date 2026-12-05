/** Independently refresh the visibility policy and the smaller campaign graph. */
import type { Config } from './env.ts';
import type { SearchDatabase } from './search-index.ts';

export const MODERATION_MAX_AGE_MS = 5 * 60_000;
export const CLOCK_TOLERANCE_MS = 5000;
const POLICY_KINDS = ['publication', 'key', 'revoked', 'source', 'source_host'];
const MAX_D1_PAYLOAD = 192 * 1024;
const encoded = new TextEncoder();

/** Cap the bytes sent in each bound JSON array, including its separators. */
export function* packSearchRows(rows: Iterable<unknown>): Generator<string> {
  let entries: string[] = [];
  let bytes = 2;
  for (const row of rows) {
    const entry = JSON.stringify(row);
    const size = encoded.encode(entry).byteLength;
    if (size + 2 > MAX_D1_PAYLOAD) throw new Error('Oversized search index row');
    if (bytes + size + 1 > MAX_D1_PAYLOAD && entries.length) {
      yield `[${entries.join(',')}]`;
      entries = [];
      bytes = 2;
    }
    bytes += size + Number(entries.length > 0);
    entries.push(entry);
  }
  if (entries.length) yield `[${entries.join(',')}]`;
}

async function hashSnapshot(data: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded.encode(JSON.stringify(data))));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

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
  const digest = await hashSnapshot(data.rules);
  const heartbeat = await db
    .prepare(`UPDATE search_edge_state SET policy_observed_at = ?
      WHERE singleton = 1 AND policy_observed_at < ? AND policy_digest = ? RETURNING singleton`)
    .bind(data.observed_at, data.observed_at, digest)
    .first();
  if (heartbeat) return;
  const token = crypto.randomUUID();
  await db.batch([
    db
      .prepare(`UPDATE search_edge_state SET policy_observed_at = ?, policy_token = ?, policy_digest = ?
        WHERE singleton = 1 AND policy_observed_at < ?`)
      .bind(data.observed_at, token, digest, data.observed_at),
    db.prepare('DELETE FROM search_blocks WHERE (SELECT policy_token FROM search_edge_state WHERE singleton = 1) = ?').bind(token),
    ...Array.from(packSearchRows(data.rules), (chunk) =>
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
  const data = (await fetchSearchFeed(config, fetcher, new URLSearchParams({ graph: '1' }))) as {
    campaigns?: unknown[];
    fields?: unknown[];
    children?: unknown[];
    placements?: unknown[];
    contributors?: unknown[] | null;
    activity?: unknown;
    totals?: unknown;
    max_charters?: number;
  } | null;
  if (
    !data ||
    !Array.isArray(data.campaigns) ||
    !Array.isArray(data.fields) ||
    !Array.isArray(data.children) ||
    !Array.isArray(data.placements) ||
    typeof data.max_charters !== 'number'
  ) {
    throw new Error('Invalid search campaign graph');
  }
  const parts = { children: data.children, fields: data.fields, placements: data.placements, contributors: data.contributors ?? [] };
  const digest = await hashSnapshot([data.campaigns, parts]);
  const fenced = '(SELECT lease FROM search_sync WHERE singleton = 1) = ?';
  const totals = data.totals ? JSON.stringify(data.totals) : null;
  const activity = data.activity ? JSON.stringify(data.activity) : null;
  const available = +Array.isArray(data.contributors);
  const state = 'graph_refreshed_at = ?, max_charters = ?, totals = ?, activity = ?, contributors_available = ?';
  const heartbeat = await db
    .prepare(`UPDATE search_edge_state SET ${state}
      WHERE singleton = 1 AND graph_digest = ? AND ${fenced} RETURNING singleton`)
    .bind(started, data.max_charters, totals, activity, available, digest, lease)
    .first();
  if (heartbeat) return;
  await db.batch([
    db
      .prepare(`UPDATE search_edge_state SET ${state}, graph_digest = ? WHERE singleton = 1 AND ${fenced}`)
      .bind(started, data.max_charters, totals, activity, available, digest, lease),
    db.prepare(`DELETE FROM search_graph_campaigns WHERE ${fenced}`).bind(lease),
    db.prepare(`DELETE FROM search_graph_parts WHERE ${fenced}`).bind(lease),
    ...Array.from(packSearchRows(data.campaigns), (chunk) =>
      db
        .prepare(`INSERT INTO search_graph_campaigns
      SELECT value ->> '$[0]', value ->> '$[1]', value ->> '$[2]', value ->> '$[3]' FROM json_each(?) WHERE ${fenced}`)
        .bind(chunk, lease),
    ),
    ...Object.entries(parts).flatMap(([kind, rows]) =>
      Array.from(packSearchRows(rows), (chunk, ordinal) =>
        db.prepare(`INSERT INTO search_graph_parts SELECT ?, ?, ? WHERE ${fenced}`).bind(kind, ordinal, chunk, lease),
      ),
    ),
  ]);
}
