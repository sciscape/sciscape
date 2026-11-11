/**
 * Catalog page (`/`) query parsing, PostgREST query construction, and keyset cursors.
 *
 * A cursor carries the last row's sort values, the active filters, and the sort mode. It is
 * rejected unless it decodes to exactly that shape and its filters and sort equal the request's.
 */
import { DIGEST_RE, FILTER_PREFIX_RE, isKeyX, SCHEME_RE } from './shared/ids.ts';

export const SORTS = {
  rated: { label: 'Top rated', column: 'vote_score' },
  latest: { label: 'Newest first', column: null },
  cited: { label: 'Most cited', column: 'citing_publications' },
  cited24h: { label: 'Most cited (24h)', column: 'citing_publications_24h' },
  cited48h: { label: 'Most cited (48h)', column: 'citing_publications_48h' },
  cited7d: { label: 'Most cited (7d)', column: 'citing_publications_7d' },
} as const;
export type Sort = keyof typeof SORTS;

export const PAGE_SIZE = 20;
export const MAX_QUERY_LENGTH = 300;
const MAX_CURSOR_LENGTH = 1200;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const KNOWN_PARAMS = ['q', 'prefix', 'scheme', 'code', 'domain', 'key', 'sort', 'cursor'] as const;
/** Form-only parameter: `subject=<scheme>:<code>` from the grouped selector. */
const FORM_PARAMS = ['subject'] as const;

export interface Filters {
  q?: string;
  prefix?: string;
  scheme?: string;
  code?: string;
  domain?: string;
  key?: string;
}

export interface Position {
  accepted_at: string;
  id: string;
  /** Selected citation count (cited sorts only). */
  count?: number;
}

export interface HomeQuery {
  filters: Filters;
  sort: Sort;
  after: Position | null;
  cursor: string | null;
}

export type HomeParse = { kind: 'ok'; query: HomeQuery } | { kind: 'redirect'; location: string } | { kind: 'error'; message: string };

function isSort(value: string): value is Sort {
  return Object.hasOwn(SORTS, value);
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

function validCode(code: string): boolean {
  return codePoints(code) <= 128 && code.trim() !== '' && !/[\u0000-\u001f\u007f]/.test(code);
}

/** Validate filters; returns an error message or null. */
function checkFilters(f: Filters): string | null {
  if (f.q !== undefined && (codePoints(f.q) > MAX_QUERY_LENGTH || /[\u0000-\u001f\u007f]/.test(f.q))) {
    return `Search text is limited to ${MAX_QUERY_LENGTH} characters.`;
  }
  if (f.prefix !== undefined && !FILTER_PREFIX_RE.test(f.prefix)) {
    return 'The prefix filter takes 1–63 lowercase hexadecimal characters.';
  }
  if ((f.scheme === undefined) !== (f.code === undefined)) return 'Subject filters need both scheme and code.';
  if (f.scheme !== undefined && !SCHEME_RE.test(f.scheme)) return 'Invalid category scheme.';
  if (f.code !== undefined && !validCode(f.code)) return 'Invalid category code.';
  if (f.domain !== undefined && !DOMAIN_RE.test(f.domain)) return 'Invalid domain.';
  if (f.key !== undefined && !isKeyX(f.key)) return 'The key filter takes a canonical Ed25519 JWK x value (43 characters).';
  return null;
}

/** Canonical query string for filters + sort (+ cursor). Empty string for the default page. */
export function homeSearch(filters: Filters, sort: Sort, cursor?: string | null): string {
  const params = new URLSearchParams();
  for (const name of ['q', 'prefix', 'scheme', 'code', 'domain', 'key'] as const) {
    const value = filters[name];
    if (value !== undefined) params.set(name, value);
  }
  if (sort !== 'latest') params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  const s = params.toString();
  return s ? `?${s}` : '';
}

export function isFiltered(filters: Filters): boolean {
  return Object.values(filters).some((v) => v !== undefined);
}

export function parseHomeQuery(params: URLSearchParams): HomeParse {
  const seen = new Map<string, string>();
  let needsRedirect = false;
  for (const [name, value] of params) {
    if (seen.has(name)) return { kind: 'error', message: `Parameter "${name}" appears more than once.` };
    seen.set(name, value);
    const known = (KNOWN_PARAMS as readonly string[]).includes(name) || (FORM_PARAMS as readonly string[]).includes(name);
    if (!known || value === '' || (FORM_PARAMS as readonly string[]).includes(name)) needsRedirect = true;
  }
  const get = (name: string): string | undefined => {
    const v = seen.get(name);
    return v === undefined || v === '' ? undefined : v;
  };
  const filters: Filters = {};
  const q = get('q')?.trim();
  if (q) filters.q = q;
  if (q !== seen.get('q') && seen.has('q')) needsRedirect = true;
  const prefix = get('prefix');
  if (prefix !== undefined) filters.prefix = prefix;
  let scheme = get('scheme');
  let code = get('code');
  const subject = get('subject');
  if (subject !== undefined) {
    const i = subject.indexOf(':');
    if (i <= 0) return { kind: 'error', message: 'Invalid subject.' };
    scheme = subject.slice(0, i);
    code = subject.slice(i + 1);
  }
  if (scheme !== undefined) filters.scheme = scheme;
  if (code !== undefined) filters.code = code;
  const domainRaw = get('domain');
  if (domainRaw !== undefined) {
    const domain = domainRaw.trim().toLowerCase().replace(/\.$/, '');
    if (domain !== domainRaw) needsRedirect = true;
    filters.domain = domain;
  }
  const key = get('key')?.trim();
  if (key !== undefined) {
    if (key !== get('key')) needsRedirect = true;
    filters.key = key;
  }
  const sortRaw = get('sort') ?? 'latest';
  if (!isSort(sortRaw)) return { kind: 'error', message: 'Unknown sort mode.' };
  const sort: Sort = sortRaw;
  if (seen.get('sort') === 'latest') needsRedirect = true;
  const problem = checkFilters(filters);
  if (problem) return { kind: 'error', message: problem };

  const cursor = get('cursor') ?? null;
  if (needsRedirect) {
    // Form submissions start a new listing; an explicit cursor survives only if it still matches.
    const keep = subject === undefined && cursor !== null && decodeCursor(cursor, filters, sort) !== null ? cursor : null;
    return { kind: 'redirect', location: `/${homeSearch(filters, sort, keep)}` };
  }
  let after: Position | null = null;
  if (cursor !== null) {
    after = decodeCursor(cursor, filters, sort);
    if (after === null) return { kind: 'error', message: 'Invalid or mismatched cursor. Start again from the first page.' };
  }
  return { kind: 'ok', query: { filters, sort, after, cursor } };
}

function b64urlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return b64urlEncode(decoded) === text ? decoded : null;
  } catch {
    return null;
  }
}

function filtersEqual(a: Filters, b: Filters): boolean {
  for (const name of ['q', 'prefix', 'scheme', 'code', 'domain', 'key'] as const) {
    if (a[name] !== b[name]) return false;
  }
  return true;
}

export function encodeCursor(filters: Filters, sort: Sort, position: Position): string {
  const f: Record<string, string> = {};
  for (const name of ['q', 'prefix', 'scheme', 'code', 'domain', 'key'] as const) {
    const value = filters[name];
    if (value !== undefined) f[name] = value;
  }
  const body: Record<string, unknown> = { v: 1, s: sort, f, a: position.accepted_at, i: position.id };
  if (SORTS[sort].column) body.c = position.count ?? 0;
  return b64urlEncode(JSON.stringify(body));
}

/** Decode and validate a cursor against the request's filters and sort; null if invalid. */
export function decodeCursor(cursor: string, filters: Filters, sort: Sort): Position | null {
  if (cursor.length > MAX_CURSOR_LENGTH) return null;
  const text = b64urlDecode(cursor);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const cited = SORTS[sort].column !== null;
  const expectedKeys = cited ? ['a', 'c', 'f', 'i', 's', 'v'] : ['a', 'f', 'i', 's', 'v'];
  if (Object.keys(o).sort().join(',') !== expectedKeys.join(',')) return null;
  if (o.v !== 1 || o.s !== sort) return null;
  if (typeof o.a !== 'string' || !TIMESTAMP_RE.test(o.a) || Number.isNaN(Date.parse(o.a))) return null;
  if (typeof o.i !== 'string' || !DIGEST_RE.test(o.i)) return null;
  if (cited && (typeof o.c !== 'number' || !Number.isSafeInteger(o.c) || (sort !== 'rated' && o.c < 0))) return null;
  if (!o.f || typeof o.f !== 'object' || Array.isArray(o.f)) return null;
  const f = o.f as Record<string, unknown>;
  const decoded: Filters = {};
  for (const [name, v] of Object.entries(f)) {
    if (!['q', 'prefix', 'scheme', 'code', 'domain', 'key'].includes(name) || typeof v !== 'string') return null;
    decoded[name as keyof Filters] = v;
  }
  if (!filtersEqual(decoded, filters)) return null;
  const position: Position = { accepted_at: o.a, id: o.i };
  if (cited) position.count = o.c as number;
  return position;
}

export const LIST_COLUMNS =
  'id,public_key,title,abstract,categories,display,accepted_at,proven_at,admission_accounts,current_accounts,publisher_names,revoked,descriptors,citing_publications,upvotes,downvotes';

/** PostgREST parameters for one catalog page (PAGE_SIZE + 1 rows to detect more). */
export function catalogParams(query: HomeQuery): [string, string][] {
  const { filters, sort, after } = query;
  const column = SORTS[sort].column;
  const select = column && column !== 'citing_publications' ? `${LIST_COLUMNS},${column}` : LIST_COLUMNS;
  const params: [string, string][] = [['select', select]];
  if (filters.q !== undefined) params.push(['search_text', `plfts(simple).${filters.q}`]);
  if (filters.prefix !== undefined) params.push(['id', `like.${filters.prefix}*`]);
  if (filters.scheme !== undefined && filters.code !== undefined) {
    params.push(['categories', `cs.${JSON.stringify([{ scheme: filters.scheme, code: filters.code }])}`]);
  }
  if (filters.domain !== undefined) {
    params.push(['admission_accounts', `cs.${JSON.stringify([{ type: 'domain', id: filters.domain }])}`]);
  }
  if (filters.key !== undefined) params.push(['public_key->>x', `eq.${filters.key}`]);
  if (after) {
    // Values are validated (timestamp, hex digest, integer), so they cannot alter the filter syntax.
    const tail = `accepted_at.lt.${after.accepted_at},and(accepted_at.eq.${after.accepted_at},id.lt.${after.id})`;
    params.push(['or', column ? `(${column}.lt.${after.count},and(${column}.eq.${after.count},or(${tail})))` : `(${tail})`]);
  }
  params.push(['order', column ? `${column}.desc,accepted_at.desc,id.desc` : 'accepted_at.desc,id.desc']);
  params.push(['limit', String(PAGE_SIZE + 1)]);
  return params;
}
