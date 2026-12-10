/**
 * Catalog page (`/`) query parsing, search request construction, and keyset cursors.
 *
 * A cursor carries the last row's sort values, the active filters, and the sort mode. It is
 * rejected unless it decodes to exactly that shape and its filters and sort equal the request's.
 */
import { parseAccountFilter, parseAccountSearch } from './shared/affiliations.ts';
import { isCampaignScope } from './shared/campaign-scope.ts';
import { DIGEST_RE, FILTER_PREFIX_RE, isKeyX, SCHEME_RE } from './shared/ids.ts';

export const SORTS = {
  relevance: { label: 'Relevance', column: 'relevance' },
  rated: { label: 'Top rated', column: 'vote_score' },
  latest: { label: 'Newest', column: null },
  cited: { label: 'Most cited', column: 'citing_publications' },
} as const;
export type Sort = keyof typeof SORTS;

export const PAGE_SIZE = 20;
export const MAX_QUERY_LENGTH = 300;
const MAX_CURSOR_LENGTH = 8192;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const SCALAR_FILTERS = [
  'q',
  'campaign',
  'contributions_only',
  'prefix',
  'scheme',
  'code',
  'account',
  'contributor',
  'key',
  'publisher',
  'range',
] as const;
const KNOWN_PARAMS = [...SCALAR_FILTERS, 'tag', 'sort', 'cursor'] as const;
const RANGES = ['24h', '7d', 'all'] as const;
export type DateRange = (typeof RANGES)[number];
const MAX_TAGS = 5;

export function normalizeTag(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function dateRange(filters: Filters): DateRange {
  return filters.range ?? 'all';
}

function hasDiscoveryFilters(filters: Filters): boolean {
  return Object.entries(filters).some(([key, value]) => key !== 'range' && value !== undefined);
}

export function defaultSort(filters: Filters): Sort {
  if (filters.q) return 'relevance';
  return dateRange(filters) === '24h' && !hasDiscoveryFilters(filters) ? 'cited' : 'latest';
}
export interface Filters {
  q?: string;
  campaign?: string;
  contributions_only?: '1';
  prefix?: string;
  scheme?: string;
  code?: string;
  account?: string;
  contributor?: string;
  key?: string;
  publisher?: string;
  range?: DateRange;
  tags?: string[];
}

export interface Position {
  accepted_at: string;
  id: string;
  /** Integer sort value, including the scaled relevance score. */
  count?: number;
  asOf?: string;
  /** Retain the search backend and score scale that issued the cursor. */
  backend?: 'd1' | 'edge';
}

export interface HomeQuery {
  filters: Filters;
  sort: Sort;
  after: Position | null;
  cursor: string | null;
}

type SearchParse = { kind: 'ok'; query: HomeQuery } | { kind: 'error'; message: string };
export type HomeParse = SearchParse | { kind: 'redirect'; location: string };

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
  if (f.campaign !== undefined && !isCampaignScope(f.campaign)) {
    return 'The campaign filter takes a field slug or a 64-character campaign digest.';
  }
  if (f.contributions_only !== undefined && f.contributions_only !== '1') {
    return 'Invalid contributions_only flag.';
  }
  if (f.contributions_only !== undefined && f.campaign === undefined) {
    return 'The contributions_only option requires a campaign scope.';
  }
  if (f.prefix !== undefined && !FILTER_PREFIX_RE.test(f.prefix)) {
    return 'The prefix filter takes 1–63 lowercase hexadecimal characters.';
  }
  if ((f.scheme === undefined) !== (f.code === undefined)) return 'Subject filters need both scheme and code.';
  if (f.scheme !== undefined && !SCHEME_RE.test(f.scheme)) return 'Invalid category scheme.';
  if (f.code !== undefined && !validCode(f.code)) return 'Invalid category code.';
  if (f.contributor !== undefined && !parseAccountFilter(f.contributor)) return 'Invalid contributor filter.';
  if (f.publisher !== undefined && (codePoints(f.publisher) > 80 || /[\u0000-\u001f\u007f]/.test(f.publisher))) {
    return 'Publisher search is limited to 80 characters.';
  }
  if (f.range !== undefined && !RANGES.includes(f.range)) return 'Unknown publication date range.';
  if (f.tags && (f.tags.length > MAX_TAGS || f.tags.some((tag) => !tag || codePoints(tag) > 64 || /[\u0000-\u001f\u007f]/.test(tag))))
    return 'Use up to five keywords, each up to 64 characters.';
  if (f.key !== undefined && !isKeyX(f.key)) return 'The key filter takes a canonical Ed25519 JWK x value (43 characters).';
  return null;
}

/** Canonical query string for filters + sort (+ cursor). Empty string for the default page. */
export function homeSearch(filters: Filters, sort: Sort, cursor?: string | null): string {
  const params = new URLSearchParams();
  for (const name of SCALAR_FILTERS) {
    const value = filters[name];
    if (value !== undefined) params.set(name, value);
  }
  for (const tag of filters.tags ?? []) params.append('tag', tag);
  if (sort !== defaultSort(filters)) params.set('sort', sort);
  if (cursor) params.set('cursor', cursor);
  const s = params.toString();
  return s ? `?${s}` : '';
}

export function isFiltered(filters: Filters): boolean {
  return Object.values(filters).some((v) => v !== undefined);
}

function parseSearchQuery(params: URLSearchParams, mode: 'api'): SearchParse;
function parseSearchQuery(params: URLSearchParams, mode: 'home'): HomeParse;
function parseSearchQuery(params: URLSearchParams, mode: 'api' | 'home'): HomeParse {
  const seen = new Map<string, string>();
  let needsRedirect = false;
  const tags: string[] = [];
  for (const [name, value] of params) {
    if (name === 'tag') {
      if (tags.length >= MAX_TAGS || /[\u0000-\u001f\u007f]/.test(value)) {
        return { kind: 'error', message: 'Use up to five valid keywords.' };
      }
      tags.push(value);
      continue;
    }
    if (seen.has(name)) return { kind: 'error', message: `Parameter "${name}" appears more than once.` };
    seen.set(name, value);
    if (!(KNOWN_PARAMS as readonly string[]).includes(name) || value === '') needsRedirect = true;
  }
  const get = (name: string): string | undefined => {
    const v = seen.get(name);
    return v === undefined || v === '' ? undefined : v;
  };
  const filters: Filters = {};
  const searchText = get('q')?.trim();
  const accountSearch = searchText ? parseAccountSearch(searchText) : null;
  const q = accountSearch ? undefined : searchText;
  if (q) filters.q = q;
  if (q !== seen.get('q') && seen.has('q')) needsRedirect = true;
  const campaignRaw = get('campaign');
  if (campaignRaw !== undefined) {
    const normalizedCampaign = campaignRaw.trim().toLowerCase();
    if (normalizedCampaign) {
      filters.campaign = normalizedCampaign;
      if (normalizedCampaign !== campaignRaw) needsRedirect = true;
    } else {
      needsRedirect = true;
    }
  }
  const contribRaw = get('contributions_only');
  if (contribRaw !== undefined) {
    const lower = contribRaw.trim().toLowerCase();
    if (lower === '1' || lower === 'true') {
      filters.contributions_only = '1';
      if (contribRaw !== '1') needsRedirect = true;
    } else if (lower === '0' || lower === 'false') {
      needsRedirect = true;
    } else {
      return { kind: 'error', message: 'Invalid contributions_only flag.' };
    }
  }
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
  const accountRaw = get('account') ?? (domainRaw === undefined ? undefined : `domain:${domainRaw}`);
  if (accountRaw !== undefined || accountSearch) {
    const account = accountSearch ?? parseAccountFilter(accountRaw ?? '');
    if (!account) return { kind: 'error', message: 'Invalid account filter.' };
    filters.account = `${account.type}:${account.id}`;
    if (filters.account !== get('account')) needsRedirect = true;
  }
  const contributorRaw = get('contributor');
  if (contributorRaw !== undefined) {
    const contributor = parseAccountFilter(contributorRaw);
    if (!contributor) return { kind: 'error', message: 'Invalid contributor filter.' };
    filters.contributor = `${contributor.type}:${contributor.id}`;
    if (filters.contributor !== contributorRaw) needsRedirect = true;
  }
  const key = get('key')?.trim();
  if (key !== undefined) {
    if (key !== get('key')) needsRedirect = true;
    filters.key = key;
  }
  const publisher = get('publisher')?.trim();
  if (publisher) filters.publisher = publisher;
  if (publisher !== get('publisher')) needsRedirect = true;
  const range = get('range') ?? (mode === 'api' ? 'all' : undefined);
  if (range !== undefined) {
    if (!(RANGES as readonly string[]).includes(range)) return { kind: 'error', message: 'Unknown publication date range.' };
    filters.range = range as DateRange;
  }
  const extraTag = get('add_tag');
  if (extraTag) tags.push(extraTag);
  const normalizedTags = [...new Set(tags.map(normalizeTag).filter(Boolean))].sort();
  if (normalizedTags.length) filters.tags = normalizedTags;
  if (extraTag || JSON.stringify(tags) !== JSON.stringify(normalizedTags)) needsRedirect = true;
  const problem = checkFilters(filters);
  if (problem) return { kind: 'error', message: problem };
  const cursor = (mode === 'api' ? seen.get('cursor') : get('cursor')) ?? null;
  if (mode === 'home' && cursor && filters.range === undefined) {
    // Pre-date-filter cursors always covered all time. New links carry an explicit range.
    const legacySorts = get('sort') ? [get('sort')] : [defaultSort(filters), 'latest'];
    for (const legacySort of legacySorts) {
      if (!legacySort || !isSort(legacySort) || (legacySort === 'relevance' && !q)) continue;
      const position = decodeCursor(cursor, filters, legacySort);
      if (position) {
        const legacyFilters: Filters = { ...filters, range: 'all' };
        return {
          kind: 'redirect',
          location: `/${homeSearch(legacyFilters, legacySort, encodeCursor(legacyFilters, legacySort, position))}`,
        };
      }
    }
  }
  // Retired sort links use the corresponding current mode; old cursors cannot be reused.
  const requestedSort = get('sort') ?? defaultSort(filters);
  const sortRaw = ['cited24h', 'cited48h', 'cited7d'].includes(requestedSort)
    ? 'cited'
    : requestedSort === 'upvoted'
      ? 'rated'
      : requestedSort;
  if (sortRaw !== requestedSort) {
    needsRedirect = true;
    if (cursor && filters.range === undefined) filters.range = 'all';
  }
  if (!isSort(sortRaw)) return { kind: 'error', message: 'Unknown sort mode.' };
  const sort: Sort = sortRaw === 'relevance' && !q ? defaultSort(filters) : sortRaw;
  if (sort !== sortRaw) needsRedirect = true;
  if (seen.get('sort') === defaultSort(filters)) needsRedirect = true;

  if (mode === 'home' && needsRedirect) {
    // Form submissions start a new listing; an explicit cursor survives only if it still matches.
    const position = subject === undefined && cursor !== null ? decodeCursor(cursor, filters, sort) : null;
    const keep = position ? encodeCursor(filters, sort, position) : null;
    return { kind: 'redirect', location: `/${homeSearch(filters, sort, keep)}` };
  }
  let after: Position | null = null;
  if (cursor !== null) {
    after = decodeCursor(cursor, filters, sort);
    if (after === null) return { kind: 'error', message: 'Invalid or mismatched cursor. Start again from the first page.' };
  }
  return { kind: 'ok', query: { filters, sort, after, cursor } };
}

export function parseHomeQuery(params: URLSearchParams): HomeParse {
  return parseSearchQuery(params, 'home');
}

/** Validate API cursors against normalized filters, including the implicit all-time range. */
export function parseApiSearchQuery(params: URLSearchParams): SearchParse {
  return parseSearchQuery(params, 'api');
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
  for (const name of SCALAR_FILTERS) {
    if (a[name] !== b[name]) return false;
  }
  return JSON.stringify(a.tags ?? []) === JSON.stringify(b.tags ?? []);
}

type CursorSort = Sort | 'campaign_activity';

function cursorUsesCount(sort: CursorSort): boolean {
  return sort === 'campaign_activity' || SORTS[sort].column !== null;
}

export function encodeCursor(filters: Filters, sort: CursorSort, position: Position): string {
  const f: Record<string, string | string[]> = {};
  for (const name of SCALAR_FILTERS) {
    const value = filters[name];
    if (value !== undefined) f[name] = value;
  }
  if (filters.tags?.length) f.tags = filters.tags;
  const body: Record<string, unknown> = { v: sort === 'relevance' ? 2 : 1, s: sort, f, a: position.accepted_at, i: position.id };
  if (position.asOf) body.t = position.asOf;
  if (position.backend) body.b = position.backend;
  if (cursorUsesCount(sort)) body.c = position.count ?? 0;
  return b64urlEncode(JSON.stringify(body));
}

/** Decode and validate a cursor against the request's filters and sort; null if invalid. */
export function decodeCursor(cursor: string, filters: Filters, sort: CursorSort): Position | null {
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
  const cited = cursorUsesCount(sort);
  const expectedKeys = cited ? ['a', 'c', 'f', 'i', 's', 'v'] : ['a', 'f', 'i', 's', 'v'];
  if (o.t !== undefined) expectedKeys.push('t');
  if (o.b !== undefined) {
    if (o.b === 'd1' ? sort !== 'latest' && sort !== 'relevance' : o.b !== 'edge' || sort === 'campaign_activity') return null;
    expectedKeys.push('b');
  }
  if (Object.keys(o).sort().join(',') !== expectedKeys.sort().join(',')) return null;
  if (o.t !== undefined && (typeof o.t !== 'string' || !TIMESTAMP_RE.test(o.t) || Number.isNaN(Date.parse(o.t)))) return null;
  // Earlier relevance cursors stored result positions, not per-paper text scores.
  if (o.v !== (sort === 'relevance' ? 2 : 1) || o.s !== sort) return null;
  if (typeof o.a !== 'string' || !TIMESTAMP_RE.test(o.a) || Number.isNaN(Date.parse(o.a))) return null;
  if (typeof o.i !== 'string' || !DIGEST_RE.test(o.i)) return null;
  if (cited && (typeof o.c !== 'number' || !Number.isSafeInteger(o.c) || (sort !== 'rated' && o.c < 0))) return null;
  if (!o.f || typeof o.f !== 'object' || Array.isArray(o.f)) return null;
  const f = o.f as Record<string, unknown>;
  const decoded: Filters = {};
  for (const [name, v] of Object.entries(f)) {
    if (name === 'tags') {
      if (!Array.isArray(v) || !v.every((tag) => typeof tag === 'string')) return null;
      decoded.tags = v;
    } else if (name === 'domain' || name === 'account') {
      if (typeof v !== 'string' || decoded.account !== undefined) return null;
      decoded.account = name === 'domain' ? `domain:${v}` : v;
    } else {
      if (!(SCALAR_FILTERS as readonly string[]).includes(name) || typeof v !== 'string') return null;
      if (name === 'range') {
        if (!(RANGES as readonly string[]).includes(v)) return null;
        decoded.range = v as DateRange;
      } else if (name === 'contributions_only') {
        if (v !== '1') return null;
        decoded.contributions_only = '1';
      } else decoded[name as Exclude<(typeof SCALAR_FILTERS)[number], 'range' | 'contributions_only'>] = v;
    }
  }
  if (!filtersEqual(decoded, filters) || (o.b === 'd1' && !decoded.q)) return null;
  const position: Position = { accepted_at: o.a, id: o.i };
  if (typeof o.t === 'string') position.asOf = o.t;
  if (o.b === 'd1' || o.b === 'edge') position.backend = o.b;
  if (cited) position.count = o.c as number;
  return position;
}
