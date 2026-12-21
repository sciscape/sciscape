/** D1 selects and ranks candidates. Postgres hydrates only those IDs under current visibility rules. */
import type { Filters, Position, Sort } from './cursor.ts';
import { DIGEST_RE } from './shared/ids.ts';
import { type Supabase, UpstreamError } from './supabase.ts';

type Parameter = string | number | null;

export interface SearchStatement {
  bind(...values: Parameter[]): SearchStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface SearchSession {
  prepare(sql: string): SearchStatement;
}

export interface SearchDatabase extends SearchSession {
  withSession(constraint?: 'first-unconstrained'): SearchSession;
  batch(statements: SearchStatement[]): Promise<{ results: Record<string, unknown>[] }[]>;
}

interface Candidate {
  id: string;
  accepted_at: string;
  sort_value: number;
}

export type SearchRow = Record<string, unknown> & { search_backend?: 'd1' | 'edge' };

export interface SearchQuery {
  filters: Filters;
  sort: Sort;
  after: Position | null;
  asOf?: string;
  since?: string;
  papersOnly?: boolean;
  limit: number;
  cli?: { admissionDomain?: string };
}

const DISPLAY_FIELDS =
  'id,public_key,title,abstract,categories,keywords,display,accepted_at,proven_at,admission_accounts,current_accounts,publisher_names,revoked,descriptors,citing_publications,upvotes,downvotes';

// UTC with fixed fractional precision for SQLite's lexical timestamp comparisons.
export function searchTimestamp(value: string): string {
  const utc = new Date(value).toISOString();
  return `${utc.slice(0, -1)}${value.match(/\.\d{3}(\d{1,3})/)?.[1]?.padEnd(3, '0') ?? '000'}Z`;
}

export function matchExpression(q: string, plain: boolean): string | null {
  const words = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  const all = words(q);
  if (!all.length || all.length > 32) return null;
  if (plain) return all.map((word) => `"${word}"`).join(' AND ');
  if ((q.match(/"/g)?.length ?? 0) % 2) return null;

  const clauses: string[] = [];
  let include: string[] = [];
  let exclude: string[] = [];
  const finish = () => {
    if (!include.length) return false;
    clauses.push(exclude.length ? `((${include.join(' AND ')}) NOT (${exclude.join(' OR ')}))` : `(${include.join(' AND ')})`);
    include = [];
    exclude = [];
    return true;
  };
  for (const match of q.matchAll(/(-?)"([^"]*)"|([^\s"]+)/g)) {
    const token = match[3];
    if (token?.toLowerCase() === 'or') {
      if (!finish()) return null;
      continue;
    }
    const negative = token?.startsWith('-') || match[1] === '-';
    const terms = words(token ?? match[2] ?? '');
    if (!terms.length) continue;
    const parts = token === undefined ? [`"${terms.join(' ')}"`] : terms.map((word) => `"${word}"`);
    if (negative) exclude.push(parts.join(' AND '));
    else include.push(...parts);
  }
  return finish() ? clauses.join(' OR ') : null;
}

/** null selects the existing backend for a legacy cursor, unsupported filters or initial backfill. */
export async function indexedSearch(db: SearchDatabase | undefined, sb: Supabase, query: SearchQuery): Promise<SearchRow[] | null> {
  const { filters, sort, after, cli } = query;
  const match = filters.q && matchExpression(filters.q, !!cli);
  const supported =
    match &&
    !filters.campaign &&
    !filters.contributor &&
    !filters.account &&
    !filters.publisher &&
    (sort === 'latest' || sort === 'relevance') &&
    query.limit <= 101;
  if (!db || !supported || (after && !after.backend && !cli)) {
    if (after?.backend === 'd1') throw new UpstreamError('Search index is unavailable for this cursor');
    return null;
  }

  const constraints = ['search_terms MATCH ?'];
  const values: Parameter[] = [match];
  const filter = (clause: string, ...parameters: Parameter[]) => {
    constraints.push(clause);
    values.push(...parameters);
  };
  if (query.asOf) filter('d.accepted_at <= ?', searchTimestamp(query.asOf));
  if (query.since) filter('d.accepted_at >= ?', searchTimestamp(query.since));
  if (query.papersOnly) filter('d.papers_only = 1');
  if (filters.prefix) filter('d.id >= ? AND d.id < ?', filters.prefix, `${filters.prefix}g`);
  if (filters.key) filter('d.key_x = ?', filters.key);
  if (filters.scheme && filters.code) {
    filter(
      "EXISTS (SELECT 1 FROM json_each(d.categories) c WHERE c.value ->> '$.scheme' = ? AND c.value ->> '$.code' = ?)",
      filters.scheme,
      filters.code,
    );
  }
  for (const tag of filters.tags ?? []) filter('EXISTS (SELECT 1 FROM json_each(d.tags) t WHERE t.value = ?)', tag);
  if (cli?.admissionDomain) filter('EXISTS (SELECT 1 FROM json_each(d.domains) a WHERE a.value = ?)', cli.admissionDomain);

  // Keep the score independent of the contents of other documents, so index
  // updates do not change existing documents' cursor positions.
  const score =
    sort === 'relevance'
      ? '(4 * (d.rowid IN (SELECT rowid FROM search_terms WHERE search_terms MATCH ?)) + ' +
        '2 * (d.rowid IN (SELECT rowid FROM search_terms WHERE search_terms MATCH ?)) + 1)'
      : '0';
  if (sort === 'relevance') values.unshift(`title : (${match})`, `keywords : (${match})`);
  const batchSize = Math.min(50, Math.max(12, query.limit + 4));
  const sql = `
    WITH candidates AS MATERIALIZED (
      SELECT d.id, d.accepted_at, ${score} AS sort_value
      FROM search_terms JOIN search_documents d ON d.rowid = search_terms.rowid
      WHERE ${constraints.join(' AND ')}
    )
    SELECT id, accepted_at, sort_value FROM candidates
    WHERE ? IS NULL OR (sort_value, accepted_at, id) < (?, ?, ?)
    ORDER BY sort_value DESC, accepted_at DESC, id DESC LIMIT ?`;

  let session: SearchSession;
  try {
    session = db.withSession();
    const state = await session
      .prepare('SELECT ready, last_synced_at FROM search_sync WHERE singleton = 1')
      .first<{ ready: number; last_synced_at: number }>();
    if (!state?.ready) {
      if (after?.backend === 'd1') throw new Error('Search index cursor is unavailable');
      return null;
    }
    if (Date.now() - state.last_synced_at > 30 * 60_000) {
      throw new Error('Search index update is overdue');
    }
  } catch {
    throw new UpstreamError('Search index temporarily unavailable');
  }

  let position: Candidate | undefined = after
    ? { id: after.id, accepted_at: searchTimestamp(after.accepted_at), sort_value: after.count ?? 0 }
    : undefined;
  const result: SearchRow[] = [];
  // Stale hits can be filtered by moderation. Bound both reads and hydration
  // and distinguish an exhausted work budget from a genuine empty result.
  for (let batch = 0; batch < 4; batch++) {
    let candidates: Candidate[];
    try {
      ({ results: candidates } = await session
        .prepare(sql)
        .bind(...values, position?.id ?? null, position?.sort_value ?? 0, position?.accepted_at ?? '', position?.id ?? '', batchSize)
        .all<Candidate>());
    } catch {
      throw new UpstreamError('Search index temporarily unavailable');
    }
    if (candidates.length === 0) return result;
    if (candidates.some((row) => !DIGEST_RE.test(row.id))) throw new UpstreamError('Invalid search index result');
    const rows = await sb.catalog(
      'publications',
      [
        ['id', `in.(${candidates.map(({ id }) => id).join(',')})`],
        ['select', cli ? 'id,title,abstract,public_key,accepted_at' : DISPLAY_FIELDS],
      ],
      'search',
    );
    const visible = new Map(rows.map((row) => [row.id, row]));
    for (const candidate of candidates) {
      const row = visible.get(candidate.id);
      if (row) result.push({ ...row, accepted_at: candidate.accepted_at, sort_value: candidate.sort_value, search_backend: 'd1' });
      if (result.length === query.limit) return result;
    }
    if (candidates.length < batchSize) return result;
    position = candidates.at(-1);
  }
  throw new UpstreamError('Search index visibility filter needs to catch up');
}
