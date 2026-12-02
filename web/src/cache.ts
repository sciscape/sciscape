/**
 * Edge cache for rendered pages and sitemaps.
 *
 * Every cache key embeds a tag derived from `cache_versions()` (latest moderation event,
 * admission, revocation, claim check, and retained timestamp proof). Any of those changes yields new keys, so cached
 * content that might expose a newly blocked publication is never served again. If the
 * versions cannot be read, callers answer `503` (current moderation state unavailable).
 */
import type { Deps, ExecutionContextLike } from './env.ts';
import type { Supabase } from './supabase.ts';
import { UpstreamError } from './supabase.ts';

export async function cacheTag(sb: Supabase, { contributors = false } = {}): Promise<string> {
  const v = await sb.rpc('cache_versions');
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new UpstreamError('invalid cache_versions');
  const o = v as Record<string, unknown>;
  if (typeof o.moderation_event_id !== 'number') throw new UpstreamError('invalid cache_versions');
  const versions = [
    o.moderation_event_id,
    o.latest_admission_at ?? null,
    o.latest_revocation_at ?? null,
    o.latest_claim_check_at ?? null,
    o.latest_timestamp_proof_id ?? 0,
    o.vote_event_count ?? 0,
    o.vote_claim_count ?? 0,
    o.latest_claim_invalidation_at ?? null,
    o.latest_campaign_event_id ?? 0,
    o.latest_campaign_field_at ?? null,
  ];
  if (contributors) versions.push(o.contributors_snapshot_at ?? null, o.contributors_snapshot_available ?? null);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(versions))));
  return Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function cacheKey(origin: string, tag: string, name: string): Request {
  return new Request(`${origin}/__cache/${tag}/${encodeURIComponent(name)}`, { method: 'GET' });
}

/**
 * Serve `name` from the cache under `tag`, or produce and store it. Only `200` responses are
 * stored unless the producer marks them `no-store`. That directive also reaches the client.
 * Other responses carry `clientCacheControl`.
 */
export async function cached(
  deps: Deps,
  ctx: ExecutionContextLike,
  key: Request,
  ttlSeconds: number,
  clientCacheControl: string,
  produce: () => Promise<Response>,
): Promise<Response> {
  const cache = deps.cache;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('Cache-Control', clientCacheControl);
        headers.set('X-Sciscape-Cache', 'hit');
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch {
      // A cache failure only costs a re-render.
    }
  }
  const response = await produce();
  const noStore = /(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('Cache-Control') ?? '');
  if (cache && response.status === 200 && !noStore) {
    const stored = response.clone();
    const headers = new Headers(stored.headers);
    headers.set('Cache-Control', `public, max-age=${ttlSeconds}`);
    ctx.waitUntil(cache.put(key, new Response(stored.body, { status: 200, headers })).catch(() => undefined));
  }
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', noStore ? 'no-store' : clientCacheControl);
  return new Response(response.body, { status: response.status, headers });
}

/** Cached JSON value (e.g. catalog totals) under the same versioning rule. */
export async function cachedJson<T>(
  deps: Deps,
  ctx: ExecutionContextLike,
  key: Request,
  ttlSeconds: number,
  produce: () => Promise<T>,
): Promise<T> {
  const cache = deps.cache;
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return (await hit.json()) as T;
    } catch {
      // fall through
    }
  }
  const value = await produce();
  if (cache) {
    const response = new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttlSeconds}` },
    });
    ctx.waitUntil(cache.put(key, response).catch(() => undefined));
  }
  return value;
}
