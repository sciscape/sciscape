/**
 * Edge cache for rendered pages, sitemaps, and public read APIs.
 *
 * Every cache key embeds a tag derived from `cache_versions()` (latest moderation event,
 * admission, revocation, claim check, and retained timestamp proof). Any of those changes yields new keys, so cached
 * content that might expose a newly blocked publication is never served again. If the
 * versions cannot be read, callers answer `503` (current moderation state unavailable).
 *
 * When `CACHE_VERSIONS_TTL` > 0 (e.g. 5 seconds in production), parsed `cache_versions()`
 * snapshots are reused across requests via an isolate-local plain-data TTL map (keyed by
 * `deps.fetch` so independent test harnesses never share state, and storing only parsed
 * JSON data so no I/O objects cross Worker request boundaries) backed by `caches.default`.
 * Failed lookups are never cached.
 */
import type { Deps, ExecutionContextLike } from './env.ts';
import type { Supabase } from './supabase.ts';
import { UpstreamError } from './supabase.ts';

interface VersionEntry {
  value: Record<string, unknown>;
  expiresAtMs: number;
}

const isolateVersions = new WeakMap<Deps['fetch'], Map<string, VersionEntry>>();

function validVersions(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).moderation_event_id === 'number');
}

function getIsolateMap(fetchFn: Deps['fetch']): Map<string, VersionEntry> {
  let map = isolateVersions.get(fetchFn);
  if (!map) {
    map = new Map();
    isolateVersions.set(fetchFn, map);
  }
  return map;
}

async function readCacheVersions(sb: Supabase, homepage = false, ctx?: ExecutionContextLike): Promise<Record<string, unknown>> {
  const memo = sb.getMemoizedVersions(homepage);
  if (memo) return memo;

  const ttl = sb.config.cacheVersionsTtl;
  const nowMs = sb.deps.now().getTime();
  const variant = homepage ? 'home' : 'full';
  const isolateKey = `${sb.config.supabaseUrl}|${variant}`;

  if (ttl > 0) {
    const cachedEntry = getIsolateMap(sb.deps.fetch).get(isolateKey);
    if (cachedEntry && nowMs < cachedEntry.expiresAtMs) {
      sb.setMemoizedVersions(homepage, cachedEntry.value);
      return cachedEntry.value;
    }

    if (sb.deps.cache) {
      const edgeKey = new Request(`${sb.config.origin}/__cache/versions/${variant}`, { method: 'GET' });
      try {
        const hit = await sb.deps.cache.match(edgeKey);
        if (hit) {
          const payload = (await hit.json()) as { fetchedAtMs?: unknown; value?: unknown } | null;
          if (
            payload &&
            typeof payload.fetchedAtMs === 'number' &&
            nowMs >= payload.fetchedAtMs &&
            nowMs - payload.fetchedAtMs < ttl * 1000 &&
            validVersions(payload.value)
          ) {
            getIsolateMap(sb.deps.fetch).set(isolateKey, {
              value: payload.value,
              expiresAtMs: payload.fetchedAtMs + ttl * 1000,
            });
            sb.setMemoizedVersions(homepage, payload.value);
            return payload.value;
          }
        }
      } catch {
        // Cache read failure falls through to Supabase.
      }
    }
  }

  const v = await sb.rpc('cache_versions', homepage ? { p_homepage: 'true' } : undefined);
  if (!validVersions(v)) throw new UpstreamError('invalid cache_versions');
  sb.setMemoizedVersions(homepage, v);

  if (ttl > 0) {
    const fetchedAtMs = sb.deps.now().getTime();
    getIsolateMap(sb.deps.fetch).set(isolateKey, { value: v, expiresAtMs: fetchedAtMs + ttl * 1000 });
    if (sb.deps.cache) {
      const edgeKey = new Request(`${sb.config.origin}/__cache/versions/${variant}`, { method: 'GET' });
      const putPromise = sb.deps.cache
        .put(
          edgeKey,
          new Response(JSON.stringify({ fetchedAtMs, value: v }), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
          }),
        )
        .catch(() => undefined);
      if (ctx) ctx.waitUntil(putPromise);
    }
  }

  return v;
}

function catalogVersions(o: Record<string, unknown>): unknown[] {
  return [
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
}

async function hashTag(versions: unknown[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(versions))));
  return Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function cacheTag(sb: Supabase, ctx?: ExecutionContextLike): Promise<string> {
  return hashTag(catalogVersions(await readCacheVersions(sb, false, ctx)));
}

export async function homeCacheTags(sb: Supabase, homepage: boolean, ctx?: ExecutionContextLike) {
  const o = await readCacheVersions(sb, homepage, ctx);
  const activityAt = o.campaign_activity_snapshot_at;
  const activityAvailable = o.campaign_activity_snapshot_available;
  const contributorsAvailable = o.contributors_snapshot_available !== false;
  const feed =
    homepage && typeof o.homepage_feed_snapshot_available === 'boolean'
      ? o.homepage_feed_snapshot_available && typeof o.homepage_feed_snapshot_at === 'string'
        ? o.homepage_feed_snapshot_at
        : null
      : undefined;
  const catalog = await hashTag([
    ...(feed === undefined ? catalogVersions(o) : [o.moderation_event_id, feed]),
    o.contributors_snapshot_at ?? null,
    o.contributors_snapshot_available ?? null,
  ]);
  // Use the snapshot generation across page variants and catalog updates.
  // An older database omits both fields and still needs the catalog version.
  const activity =
    activityAvailable === false
      ? null
      : activityAvailable === true && typeof activityAt === 'string'
        ? `campaign-${encodeURIComponent(activityAt)}`
        : catalog;
  const page = activity === catalog ? catalog : `${catalog}-${activity ?? 'campaign-unavailable'}`;
  return { page, catalog, activity, feed, contributorsAvailable };
}

export async function hashCacheSegment(input: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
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
      if (hit) {
        const value = (await hit.json()) as T;
        if (value !== null) return value;
      }
    } catch {
      // fall through
    }
  }
  const value = await produce();
  if (cache && value !== null) {
    const response = new Response(JSON.stringify(value), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttlSeconds}` },
    });
    ctx.waitUntil(cache.put(key, response).catch(() => undefined));
  }
  return value;
}
