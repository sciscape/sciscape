/** Public API routes: descriptor, policy, lookups, catalog proxy, submission forwarding. */
import { cached, cacheKey, cacheTag, hashCacheSegment } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import {
  apiHeaders,
  htmlResponse,
  jsonError,
  jsonResponse,
  methodNotAllowed,
  optionsResponse,
  serviceUnavailable,
  setCors,
} from '../http.ts';
import { DIGEST_RE, isKeyX, isRevocationFile } from '../shared/ids.ts';
import {
  CATALOG_VIEWS,
  type CatalogView,
  catalogFailure,
  decodeBase64,
  filterPrefer,
  SUBMIT_FUNCTIONS,
  Supabase,
  UpstreamError,
} from '../supabase.ts';
import { policyPage } from './policy.ts';
import { protocolPage } from './protocol.ts';
import { cliCatalogSearch } from './sci-catalog-search.ts';

const READ = ['GET', 'HEAD'] as const;
const CATALOG_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';
const SOURCES_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';
const TIMESTAMPS_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';

/** Apply the method rules of a read-only route; returns a response for non-GET/HEAD methods. */
function readOnly(request: Request): Response | null {
  if (request.method === 'OPTIONS') return optionsResponse(request, READ);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed([...READ, 'OPTIONS']);
  return null;
}

export function indexDescriptor(origin: string): Record<string, string> {
  return {
    schema: 'sci-index/0.1',
    publication_lookup_url: `${origin}/api/publications/{id}/sources`,
    revocation_lookup_url: `${origin}/api/keys/{x}/revocation/{file}`,
    timestamp_lookup_url: `${origin}/api/publications/{id}/timestamps`,
    submit_url: `${origin}/api/submit/publication`,
    policy_url: `${origin}/api/policy`,
    docs_url: `${origin}/api/docs`,
    api_schema: 'sciscape-api/0.1',
    protocol_url: `${origin}/api/protocol`,
    revocation_url: `${origin}/api/submit/key_revocation`,
    timestamp_submit_url: `${origin}/api/submit/timestamp`,
    report_url: `${origin}/api/submit/report`,
    rating_url: `${origin}/api/submit/rating`,
    vote_url: `${origin}/api/submit/vote`,
    catalog_schema: 'sciscape_catalog_v1',
    catalog_url: `${origin}/api/catalog`,
    search_url: `${origin}/api/search`,
    campaign_search_url: `${origin}/api/search`,
    campaigns_url: `${origin}/api/campaigns`,
    publication_url: `${origin}/p/{id}`,
    reader_url: `${origin}/reader?sha={id}`,
  };
}

export function descriptorRoute(request: Request, origin: string): Response {
  return readOnly(request) ?? jsonResponse(indexDescriptor(origin), 200, 'public, max-age=300');
}

export function protocolRoute(request: Request, origin: string, assetVersion: string): Response {
  const early = readOnly(request);
  if (early) return early;
  const response = htmlResponse(protocolPage(origin, assetVersion), { cacheControl: 'public, max-age=300' });
  setCors(response.headers);
  return response;
}

export function policyRoute(request: Request, origin: string, assetVersion: string): Response {
  const early = readOnly(request);
  if (early) return early;
  const response = htmlResponse(policyPage(origin, assetVersion), { cacheControl: 'public, max-age=300' });
  setCors(response.headers);
  return response;
}

/** `/api/catalog/{view}`: GET/HEAD forwarded with a forced profile; preflight answered here. */
export async function catalogRoute(
  request: Request,
  url: URL,
  view: string,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (!(CATALOG_VIEWS as readonly string[]).includes(view)) {
    return jsonError(404, 'not_found', 'Unknown catalog resource');
  }
  const early = readOnly(request);
  if (early) return early;
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  // Let D1-backed SCI CLI search answer directly without calling Supabase `cache_versions()`.
  if (view === 'publications' && cfg.searchIndex) {
    try {
      const response = await cliCatalogSearch(request, url, cfg.searchIndex, sb);
      if (response) return response;
    } catch (error) {
      if (error instanceof UpstreamError) {
        return catalogFailure(request, 503, { code: 'PGRST000', message: 'Search temporarily unavailable', hint: null });
      }
      throw error;
    }
  }
  const produce = (): Promise<Response> => sb.forwardCatalog(request, view as CatalogView, url.search);
  if (request.method !== 'GET' || !deps.cache) return produce();
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) {
      return catalogFailure(request, 503, { code: 'PGRST000', message: 'Catalog temporarily unavailable', hint: null });
    }
    throw error;
  }
  const accept = request.headers.get('Accept');
  const normalizedAccept = accept && /^[\w.+*/ ,;=-]{1,200}$/.test(accept) ? accept : '';
  const range = request.headers.get('Range');
  const normalizedRange = range && range.length <= 100 ? range : '';
  const rangeUnit = request.headers.get('Range-Unit');
  const normalizedRangeUnit = rangeUnit && rangeUnit.length <= 100 ? rangeUnit : '';
  const prefer = filterPrefer(request.headers.get('Prefer')) ?? '';
  const segment = await hashCacheSegment(
    JSON.stringify([view, url.search, normalizedAccept, normalizedRange, normalizedRangeUnit, prefer]),
  );
  return cached(deps, ctx, cacheKey(cfg.origin, tag, `api-catalog:${view}:${segment}`), 60, CATALOG_CACHE_CONTROL, produce);
}

/** `/api/submit/{kind}`: POST forwarded to the Edge Function. */
export async function submitRoute(request: Request, kind: string, config: () => Config, deps: Deps): Promise<Response> {
  const fn = Object.hasOwn(SUBMIT_FUNCTIONS, kind) ? SUBMIT_FUNCTIONS[kind] : undefined;
  if (!fn) return jsonError(404, 'not_found', 'Unknown submission route');
  if (request.method === 'OPTIONS') return optionsResponse(request, ['POST']);
  if (request.method !== 'POST') return methodNotAllowed(['POST', 'OPTIONS']);
  const sb = new Supabase(config(), deps);
  return sb.forwardFunction(request, fn);
}

/** `/api/publications/{id}/sources` (SCI protocol §8.1.1). */
export async function sourcesRoute(
  request: Request,
  id: string,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  const early = readOnly(request);
  if (early) return early;
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Publication IDs are 64 lowercase hexadecimal characters');
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  const produce = async (): Promise<Response> => {
    let result: unknown;
    try {
      result = await sb.rpc('lookup_sources', { id });
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Source lookup temporarily unavailable');
      throw error;
    }
    const descriptors = (result as { descriptors?: unknown } | null)?.descriptors;
    if (!Array.isArray(descriptors) || !descriptors.every((d) => typeof d === 'string')) {
      return serviceUnavailable('Source lookup temporarily unavailable');
    }
    // Keep empty results uncached so newly registered mirrors for lookup-only publications appear immediately.
    return jsonResponse({ descriptors }, 200, descriptors.length > 0 ? SOURCES_CACHE_CONTROL : 'no-store');
  };
  if (!deps.cache) return produce();
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Source lookup temporarily unavailable');
    throw error;
  }
  return cached(deps, ctx, cacheKey(cfg.origin, tag, `api-sources:${id}`), 30, SOURCES_CACHE_CONTROL, produce);
}

function binary(bytes: Uint8Array<ArrayBuffer>, contentType: string, cacheControl: string): Response {
  const headers = apiHeaders();
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', cacheControl);
  headers.set('Content-Length', String(bytes.byteLength));
  return new Response(bytes, { status: 200, headers });
}

/** `/api/publications/{id}/timestamps` (SCI protocol §8.1.3). */
export async function timestampsRoute(
  request: Request,
  id: string,
  config: () => Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  const early = readOnly(request);
  if (early) return early;
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Publication IDs are 64 lowercase hexadecimal characters');
  const cfg = config();
  const sb = new Supabase(cfg, deps);
  const produce = async (): Promise<Response> => {
    try {
      const result = await sb.rpc('timestamp_file', { id });
      if (result === null) return jsonError(404, 'not_found', 'No retained timestamp proofs for this publication');
      if (typeof result !== 'string') throw new UpstreamError('invalid timestamp_file');
      return binary(decodeBase64(result), 'application/octet-stream', TIMESTAMPS_CACHE_CONTROL);
    } catch (error) {
      if (error instanceof UpstreamError) return serviceUnavailable('Timestamp lookup temporarily unavailable');
      throw error;
    }
  };
  if (!deps.cache) return produce();
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Timestamp lookup temporarily unavailable');
    throw error;
  }
  return cached(deps, ctx, cacheKey(cfg.origin, tag, `api-timestamps:${id}`), 300, TIMESTAMPS_CACHE_CONTROL, produce);
}

/** `/api/keys/{x}/revocation/{file}` (SCI protocol §8.1.2). Moderation blocks do not apply. */
export async function revocationRoute(request: Request, x: string, file: string, config: () => Config, deps: Deps): Promise<Response> {
  const early = readOnly(request);
  if (early) return early;
  if (!isKeyX(x)) return jsonError(400, 'invalid_key', 'Key x values are canonical 43-character base64url strings');
  if (!isRevocationFile(file)) return jsonError(404, 'not_found', 'Unknown revocation file');
  const sb = new Supabase(config(), deps);
  try {
    const result = await sb.rpc('revocation_file', { x, file });
    if (result === null) return jsonError(404, 'not_found', 'No revocation file for this key');
    if (typeof result !== 'string') throw new UpstreamError('invalid revocation_file');
    const bytes = decodeBase64(result);
    // Records and signatures are permanent once verified; proofs may grow, so keep them short-lived.
    const cache = file === 'revocation.json.sig.tsr' ? 'no-store' : 'public, max-age=3600';
    return binary(bytes, file === 'revocation.json' ? 'application/json' : 'application/octet-stream', cache);
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Revocation lookup temporarily unavailable');
    throw error;
  }
}

/** Check short-link uniqueness across every publicly resolvable publication, without caching. */
export async function shortLinkRoute(request: Request, id: string, config: () => Config, deps: Deps): Promise<Response> {
  const early = readOnly(request);
  if (early) return early;
  if (!DIGEST_RE.test(id)) return jsonError(400, 'invalid_id', 'Publication IDs are 64 lowercase hexadecimal characters');
  const prefix = id.slice(0, 12);
  try {
    const result = (await new Supabase(config(), deps).rpc('prefix_lookup', { prefix })) as {
      matches?: unknown;
      has_more?: unknown;
    } | null;
    if (!result || !Array.isArray(result.matches) || typeof result.has_more !== 'boolean')
      return serviceUnavailable('Prefix lookup temporarily unavailable');
    const match = result.matches[0] as { id?: unknown } | undefined;
    const unique = result.matches.length === 1 && result.has_more === false && match?.id === id;
    return jsonResponse({ path: unique ? `/p/${prefix}` : null }, 200, 'no-store');
  } catch (error) {
    if (error instanceof UpstreamError) return serviceUnavailable('Prefix lookup temporarily unavailable');
    throw error;
  }
}
