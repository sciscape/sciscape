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

interface SearchSession {
  prepare(sql: string): SearchStatement;
}

export interface SearchDatabase extends SearchSession {
  withSession(): SearchSession;
  batch(statements: SearchStatement[]): Promise<{ results: Record<string, unknown>[] }[]>;
}

interface Candidate {
  id: string;
  accepted_at: string;
  sort_value: number;
}

export type SearchRow = Record<string, unknown> & { search_backend?: 'd1' };

interface SearchQuery {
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

function matchExpression(q: string, plain: boolean): string | null {
  if (!plain && /(?:\bOR\b|(?:^|\s)-|")/.test(q)) return null;
  const terms = q.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  return terms.length && terms.length <= 32 ? terms.map((word) => `"${word}"`).join(' AND ') : null;
}

/** null selects the existing backend for a legacy cursor, unsupported filters or initial backfill. */
export async function indexedSearch(db: SearchDatabase | undefined, sb: Supabase, query: SearchQuery): Promise<SearchRow[] | null> {
  const { filters, sort, after, cli } = query;
  const match = filters.q && matchExpression(filters.q, !!cli);
  const supported =
    match &&
    !filters.campaign &&
    !filters.account &&
    !filters.publisher &&
    (sort === 'latest' || sort === 'relevance') &&
    query.limit <= 100;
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
  if (filters.prefix) filter('d.id GLOB ?', `${filters.prefix}*`);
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
      ? '(4 * (instr(highlight(search_terms, 0, char(1), char(2)), char(1)) > 0) + ' +
        '2 * (instr(highlight(search_terms, 1, char(1), char(2)), char(1)) > 0) + 1)'
      : '0';
  const boundary = after ? 'WHERE (sort_value, accepted_at, id) < (?, ?, ?)' : '';
  if (after) values.push(after.count ?? 0, searchTimestamp(after.accepted_at), after.id);
  // Reserve room for documents that were blocked since the last index sync.
  values.push(Math.min(100, query.limit + 4));
  const sql = `
    WITH candidates AS MATERIALIZED (
      SELECT d.id, d.accepted_at, ${score} AS sort_value
      FROM search_terms JOIN search_documents d ON d.rowid = search_terms.rowid
      WHERE ${constraints.join(' AND ')}
    )
    SELECT id, accepted_at, sort_value FROM candidates ${boundary}
    ORDER BY sort_value DESC, accepted_at DESC, id DESC LIMIT ?`;

  let candidates: Candidate[];
  try {
    const session = db.withSession();
    const state = await session.prepare('SELECT ready FROM search_sync WHERE singleton = 1').first<{ ready: number }>();
    if (!state?.ready) {
      if (after?.backend === 'd1') throw new Error('Search index cursor is unavailable');
      return null;
    }
    ({ results: candidates } = await session
      .prepare(sql)
      .bind(...values)
      .all<Candidate>());
  } catch {
    throw new UpstreamError('Search index temporarily unavailable');
  }
  if (!candidates.length) return [];
  if (candidates.some((row) => !DIGEST_RE.test(row.id))) throw new UpstreamError('Invalid search index result');
  const rows = await sb.catalog(
    'publications',
    [
      ['id', `in.(${candidates.map((row) => row.id).join(',')})`],
      ['select', cli ? 'id,title,abstract,public_key,accepted_at' : DISPLAY_FIELDS],
    ],
    'search',
  );
  const visible = new Map(rows.map((row) => [row.id, row]));
  return candidates
    .flatMap((candidate) => {
      const row = visible.get(candidate.id);
      return row ? [{ ...row, accepted_at: candidate.accepted_at, sort_value: candidate.sort_value, search_backend: 'd1' as const }] : [];
    })
    .slice(0, query.limit);
}
