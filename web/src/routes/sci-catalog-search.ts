/** Match the installed SCI CLI's PostgREST request shape. Other catalog queries keep their normal semantics. */
import type { Filters, Position } from '../cursor.ts';
import { edgeSearch } from '../edge-search.ts';
import { jsonResponse } from '../http.ts';
import { indexedSearch, type SearchDatabase } from '../search-index.ts';
import { isKeyX } from '../shared/ids.ts';
import type { Supabase } from '../supabase.ts';

const FIELDS = 'id,title,abstract,public_key,accepted_at';
const PARAMS = new Set(['select', 'search_text', 'order', 'limit', 'categories', 'admission_accounts', 'public_key->>x', 'or']);

function contained(value: string): Record<string, unknown> | null {
  if (!value.startsWith('cs.')) return null;
  try {
    const rows = JSON.parse(value.slice(3));
    return Array.isArray(rows) && rows.length === 1 && rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0]) ? rows[0] : null;
  } catch {
    return null;
  }
}

export async function cliCatalogSearch(request: Request, url: URL, db: SearchDatabase, sb: Supabase): Promise<Response | null> {
  if (
    request.headers.has('range') ||
    request.headers.has('prefer') ||
    !['application/json', '*/*', null].includes(request.headers.get('accept'))
  )
    return null;
  const params = url.searchParams;
  if ([...params.keys()].some((name) => !PARAMS.has(name) || params.getAll(name).length !== 1)) return null;
  if (params.get('select') !== FIELDS || params.get('order') !== 'accepted_at.desc,id.desc') return null;
  const text = params.get('search_text');
  const limitValue = params.get('limit') ?? '';
  const limit = Number(limitValue);
  if (!/^[1-9][0-9]{0,2}$/.test(limitValue) || limit > 101) return null;
  if (text !== null && (!text.startsWith('plfts(simple).') || text.length > 314)) return null;
  const filters: Filters = text === null ? {} : { q: text.slice(14) };
  const category = params.get('categories');
  if (category !== null) {
    const row = contained(category);
    if (!row || Object.keys(row).length !== 2 || typeof row.scheme !== 'string' || typeof row.code !== 'string') return null;
    filters.scheme = row.scheme;
    filters.code = row.code;
  }
  const account = params.get('admission_accounts');
  let admissionDomain: string | undefined;
  if (account !== null) {
    const row = contained(account);
    if (!row || Object.keys(row).length !== 2 || row.type !== 'domain' || typeof row.id !== 'string') return null;
    admissionDomain = row.id;
  }
  const key = params.get('public_key->>x');
  if (key !== null) {
    if (!key.startsWith('eq.') || !isKeyX(key.slice(3))) return null;
    filters.key = key.slice(3);
  }

  let after: Position | null = null;
  const cursor = params.get('or');
  if (cursor !== null) {
    const parsed =
      /^\(accepted_at\.lt\.(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})),and\(accepted_at\.eq\.\1,id\.lt\.([a-f0-9]{64})\)\)$/.exec(
        cursor,
      );
    if (!parsed?.[1] || !parsed[2] || !Number.isFinite(Date.parse(parsed[1]))) return null;
    after = { accepted_at: parsed[1], id: parsed[2] };
  }
  if (!filters.q && !filters.key && !filters.scheme && !admissionDomain) return null;
  const query = { filters, sort: 'latest' as const, after, limit, cli: { admissionDomain } };
  const edge = await edgeSearch(db, query);
  const rows = edge?.rows ?? (await indexedSearch(db, sb, query));
  if (rows === null) return null;
  return jsonResponse(
    rows.map(({ id, title, abstract, public_key, accepted_at }) => ({ id, title, abstract, public_key, accepted_at })),
    200,
    'no-store',
  );
}
