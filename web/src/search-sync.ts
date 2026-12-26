/** Refresh the derived D1 index with bounded, resumable batches from Supabase. */
import type { Config } from './env.ts';
import { CLOCK_TOLERANCE_MS, fetchSearchFeed, MODERATION_MAX_AGE_MS, packSearchRows, syncSearchGraph } from './search-control.ts';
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
  policy_version: string;
}

const BATCH_SIZE = 75;
const LEASE_MS = 4 * 60_000;
const SWEEP_INTERVAL_MS = 2 * 60 * 60_000;

// D1 commits these writes, the checkpoint, and lease verification together.
const APPLY_DOCUMENTS = `
  INSERT INTO search_documents (id, accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains, card, cited, rated, discovery_score, is_campaign, targets, subjects)
  SELECT entry.value ->> '$.id',
    entry.value ->> '$.document.accepted_at',
    entry.value ->> '$.document.card.title',
    coalesce((SELECT group_concat(k.value, ' ') FROM json_each(entry.value -> '$.document.card.keywords') k), ''),
    entry.value ->> '$.document.card.abstract',
    entry.value ->> '$.document.key_x',
    entry.value ->> '$.document.papers_only',
    entry.value -> '$.document.card.categories', entry.value -> '$.document.tags',
    (SELECT json_group_array(a.value ->> '$.id') FROM json_each(entry.value -> '$.document.card.admission_accounts') a
      WHERE a.value ->> '$.type' = 'domain'),
    entry.value -> '$.document.card', entry.value ->> '$.document.cited', entry.value ->> '$.document.rated',
    entry.value ->> '$.document.discovery_score',
    entry.value ->> '$.document.is_campaign', entry.value -> '$.document.targets', entry.value -> '$.document.subjects'
  FROM json_each(?) entry
  WHERE entry.value ->> '$.document' IS NOT NULL AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?
  ON CONFLICT (id) DO UPDATE SET
    accepted_at = excluded.accepted_at, title = excluded.title, keywords = excluded.keywords,
    abstract = excluded.abstract, key_x = excluded.key_x, papers_only = excluded.papers_only,
    categories = excluded.categories, tags = excluded.tags, domains = excluded.domains,
    card = excluded.card, cited = excluded.cited, rated = excluded.rated, discovery_score = excluded.discovery_score, is_campaign = excluded.is_campaign,
    targets = excluded.targets, subjects = excluded.subjects
  WHERE (accepted_at, title, keywords, abstract, key_x, papers_only, categories, tags, domains,
         card, cited, rated, discovery_score, is_campaign, targets, subjects) IS NOT
        (excluded.accepted_at, excluded.title, excluded.keywords, excluded.abstract, excluded.key_x,
         excluded.papers_only, excluded.categories, excluded.tags, excluded.domains,
         excluded.card, excluded.cited, excluded.rated, excluded.discovery_score, excluded.is_campaign, excluded.targets, excluded.subjects)`;

export async function syncSearchIndex(db: SearchDatabase, config: Config, fetcher: typeof fetch): Promise<void> {
  const lease = crypto.randomUUID();
  const started = Date.now();
  const budgetMs = 90_000;
  const state = await db
    .prepare(
      `UPDATE search_sync SET lease = ?, lease_until = ? WHERE singleton = 1 AND lease_until <= ?
       RETURNING cursor, sweep_after, policy_version`,
    )
    .bind(lease, started + LEASE_MS, started)
    .first<State>();
  if (!state) return;
  const request = async (parameter: string, entries?: Change[]): Promise<unknown> => {
    const params = new URLSearchParams({ projection: '1' });
    if (parameter === 'ack') params.set('ack', '1');
    if (parameter.startsWith('after:')) params.set('after', parameter.slice(6));
    return fetchSearchFeed(config, fetcher, params, entries && JSON.stringify(entries.map(({ id, revision }) => ({ id, revision }))));
  };

  const getBatch = async (parameter: string): Promise<{ rows: Change[]; policy_version: string }> => {
    const value = (await request(parameter)) as { rows?: Change[]; policy_version?: string } | null;
    if (
      !Array.isArray(value?.rows) ||
      value.rows.length > BATCH_SIZE ||
      (parameter === 'changes' && !/^[0-9]+$/.test(value.policy_version ?? '')) ||
      value.rows.some(
        (row) =>
          !row ||
          !DIGEST_RE.test(row.id) ||
          (row.document !== null &&
            (typeof row.document !== 'object' ||
              !('discovery_score' in row.document) ||
              typeof row.document.discovery_score !== 'number' ||
              !Number.isInteger(row.document.discovery_score) ||
              row.document.discovery_score < -1 ||
              row.document.discovery_score > 20 ||
              !('card' in row.document) ||
              !row.document.card ||
              typeof row.document.card !== 'object')) ||
          (parameter === 'changes' ? !/^[1-9][0-9]{0,17}$/.test(row.revision ?? '') : row.revision !== null),
      )
    ) {
      throw new Error('Invalid search index feed');
    }
    return { rows: value.rows, policy_version: value.policy_version ?? '' };
  };

  const apply = async (rows: Change[], sweep: boolean): Promise<void> => {
    // Bind each document once. Advance the checkpoint only after every fenced
    // write succeeds. A retry can safely replay a partially applied batch.
    for (const chunk of packSearchRows(rows.filter((row) => row.document !== null))) {
      await db.prepare(APPLY_DOCUMENTS).bind(chunk, lease).all();
    }
    const next = sweep ? (rows.at(-1)?.id ?? '') : state.cursor;
    const done = sweep && rows.length < BATCH_SIZE;
    const statements = [];
    const removed = rows.filter((row) => row.document === null).map((row) => row.id);
    if (removed.length) {
      statements.push(
        db
          .prepare(`DELETE FROM search_documents WHERE id IN
        (SELECT value FROM json_each(?))
        AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?`)
          .bind(JSON.stringify(removed), lease),
      );
    }
    if (sweep) {
      statements.push(
        db
          .prepare(`DELETE FROM search_documents WHERE id IN (
        SELECT id FROM search_documents
        WHERE id > ? AND (? OR id <= ?)
        AND id NOT IN (SELECT value FROM json_each(?))
        ORDER BY id LIMIT 150
      ) AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?`)
          .bind(state.cursor, +done, next, JSON.stringify(rows.map((row) => row.id)), lease),
      );
    }
    statements.push(
      db
        .prepare(`UPDATE search_sync SET cursor = ?, sweep_after = CASE WHEN ? THEN ? ELSE sweep_after END,
      ready = CASE WHEN ? THEN 1 ELSE ready END WHERE singleton = 1 AND lease = ? RETURNING singleton`)
        .bind(done ? '' : next, +done, started + SWEEP_INTERVAL_MS, +done, lease),
    );
    const writes = await db.batch(statements);
    if (writes.at(-1)?.results.length !== 1) throw new Error('Search index lease lost');
    if (done) state.sweep_after = started + SWEEP_INTERVAL_MS;
    if (sweep) state.cursor = done ? '' : next;
    else if (rows.length) await request('ack', rows);
  };

  try {
    const [reset] = await db.batch([
      db
        .prepare(`UPDATE search_sync SET cursor = '', sweep_after = 0
        WHERE singleton = 1 AND lease = ? AND (SELECT discovery_started FROM search_edge_state WHERE singleton = 1) = 0
        RETURNING singleton`)
        .bind(lease),
      db
        .prepare(`UPDATE search_edge_state SET projection_started = 1, discovery_started = 1 WHERE singleton = 1
        AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?`)
        .bind(lease),
    ]);
    if (reset?.results.length) {
      state.cursor = '';
      state.sweep_after = 0;
    }
    try {
      await syncSearchGraph(db, config, fetcher, lease, started);
    } catch (error) {
      console.warn('Search campaign graph refresh failed', error instanceof Error ? error.message : typeof error);
    }
    // Keep up with new submissions even while a fresh database is being seeded.
    for (let i = 0; i < 8 && Date.now() - started < budgetMs; i++) {
      const { rows, policy_version } = await getBatch('changes');
      if (policy_version !== state.policy_version) {
        await db
          .prepare("UPDATE search_sync SET cursor = '', sweep_after = 0, policy_version = ? WHERE lease = ?")
          .bind(policy_version, lease)
          .first();
        state.policy_version = policy_version;
        state.cursor = '';
        state.sweep_after = 0;
      }
      if (rows.length) await apply(rows, false);
      if (rows.length < BATCH_SIZE) {
        await db.prepare('UPDATE search_sync SET last_synced_at = ? WHERE lease = ?').bind(Date.now(), lease).first();
        break;
      }
    }
    if (state.sweep_after <= started) {
      // Reconcile visibility changes and populate a new index in bounded ID order.
      for (let i = 0; i < 40 && Date.now() - started < budgetMs; i++) {
        const { rows } = await getBatch(`after:${state.cursor}`);
        await apply(rows, true);
        if (rows.length < BATCH_SIZE) break;
      }
    }
    if (state.sweep_after > started) {
      await db
        .prepare(`UPDATE search_edge_state SET projection_ready = 1
          WHERE singleton = 1 AND projection_ready = 0 AND graph_refreshed_at > 0 AND policy_observed_at > ?
            AND (SELECT lease FROM search_sync WHERE singleton = 1) = ?`)
        .bind(Date.now() - MODERATION_MAX_AGE_MS + CLOCK_TOLERANCE_MS, lease)
        .first();
    }
  } finally {
    try {
      await db.prepare("UPDATE search_sync SET lease = '', lease_until = 0 WHERE singleton = 1 AND lease = ?").bind(lease).first();
    } catch {
      console.error('Could not release the search sync lease. It will expire automatically.');
    }
  }
}
