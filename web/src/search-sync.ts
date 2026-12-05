/** Refresh the derived D1 index with bounded, resumable batches from Supabase. */
import type { Config } from './env.ts';
import type { SearchDatabase } from './search-index.ts';
import { DIGEST_RE } from './shared/ids.ts';

interface Change {
  id: string;
  revision: string | null;
  document: object | null;
}

interface State {
  cursor: string;
  sweep_after: number;
}

const BATCH_SIZE = 150;
const LEASE_MS = 4 * 60_000;
const SWEEP_INTERVAL_MS = 86_400_000;

// D1 commits these writes, the checkpoint, and lease verification together.
const APPLY_DOCUMENTS = `
  INSERT INTO search_documents (id, accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains)
  SELECT value ->> '$.id',
    value ->> '$.document.accepted_at',
    value ->> '$.document.title',
    coalesce((SELECT group_concat(k.value, ' ') FROM json_each(value -> '$.document.keywords') k), ''),
    value ->> '$.document.abstract',
    value ->> '$.document.key_x',
    value ->> '$.document.papers_only',
    value -> '$.document.categories', value -> '$.document.tags', value -> '$.document.domains'
  FROM json_each(?)
  WHERE value ->> '$.document' IS NOT NULL AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?
  ON CONFLICT (id) DO UPDATE SET
    accepted_at = excluded.accepted_at, title = excluded.title, keywords = excluded.keywords,
    abstract = excluded.abstract, key_x = excluded.key_x, papers_only = excluded.papers_only,
    categories = excluded.categories, tags = excluded.tags, domains = excluded.domains
  WHERE (accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains) IS NOT
        (excluded.accepted_at, excluded.title, excluded.keywords, excluded.abstract, excluded.key_x,
         excluded.papers_only, excluded.categories, excluded.tags, excluded.domains)`;

export async function syncSearchIndex(db: SearchDatabase, config: Config, fetcher: typeof fetch): Promise<void> {
  const lease = crypto.randomUUID();
  const started = Date.now();
  const state = await db
    .prepare('UPDATE search_sync SET lease = ?, lease_until = ? WHERE singleton = 1 AND lease_until <= ? RETURNING cursor, sweep_after')
    .bind(lease, started + LEASE_MS, started)
    .first<State>();
  if (!state) return;
  const request = async (parameter: string, entries?: Change[]): Promise<unknown> => {
    const url = new URL('/functions/v1/search-index-sync', config.supabaseUrl);
    if (parameter === 'ack') url.searchParams.set('ack', '1');
    if (parameter.startsWith('after:')) url.searchParams.set('after', parameter.slice(6));
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        'content-type': 'application/json',
        'x-sciscape-gateway-secret': config.gatewaySecret,
      },
      body: entries && JSON.stringify(entries.map(({ id, revision }) => ({ id, revision }))),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Search index feed returned ${response.status}`);
    }
    return response.json();
  };

  const getRows = async (parameter: string): Promise<Change[]> => {
    const value = (await request(parameter)) as { rows?: Change[] } | null;
    if (
      !Array.isArray(value?.rows) ||
      value.rows.length > BATCH_SIZE ||
      value.rows.some(
        (row) =>
          !row ||
          !DIGEST_RE.test(row.id) ||
          (parameter === 'changes' ? !/^[1-9][0-9]{0,17}$/.test(row.revision ?? '') : row.revision !== null),
      )
    ) {
      throw new Error('Invalid search index feed');
    }
    return value.rows;
  };

  const apply = async (rows: Change[], sweep: boolean): Promise<void> => {
    const raw = JSON.stringify(rows);
    const next = sweep ? (rows.at(-1)?.id ?? '') : state.cursor;
    const done = sweep && rows.length < BATCH_SIZE;
    const writes = await db.batch([
      db.prepare(APPLY_DOCUMENTS).bind(raw, lease),
      db
        .prepare(`DELETE FROM search_documents WHERE id IN
        (SELECT value ->> '$.id' FROM json_each(?) WHERE value ->> '$.document' IS NULL)
        AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?`)
        .bind(raw, lease),
      db
        .prepare(`UPDATE search_sync SET cursor = ?, sweep_after = CASE WHEN ? THEN ? ELSE sweep_after END,
        ready = CASE WHEN ? THEN 1 ELSE ready END WHERE singleton = 1 AND lease = ? RETURNING singleton`)
        .bind(done ? '' : next, +done, started + SWEEP_INTERVAL_MS, +done, lease),
    ]);
    if (writes.at(-1)?.results.length !== 1) throw new Error('Search index lease lost');
    if (sweep) state.cursor = done ? '' : next;
    else if (rows.length) await request('ack', rows);
  };

  try {
    // Keep up with new submissions even while a fresh database is being seeded.
    for (let i = 0; i < 8 && Date.now() - started < 90_000; i++) {
      const rows = await getRows('changes');
      if (rows.length) await apply(rows, false);
      if (rows.length < BATCH_SIZE) break;
    }
    if (state.sweep_after > started) return;
    // Reconcile visibility changes and populate a new index in bounded ID order.
    for (let i = 0; i < 40 && Date.now() - started < 90_000; i++) {
      const rows = await getRows(`after:${state.cursor}`);
      await apply(rows, true);
      if (rows.length < BATCH_SIZE) break;
    }
  } finally {
    await db.prepare("UPDATE search_sync SET lease = '', lease_until = 0 WHERE singleton = 1 AND lease = ?").bind(lease).first();
  }
}
