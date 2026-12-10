import { describe, expect, it } from 'vitest';
import type { Deps } from '../../src/env.ts';
import { handle } from '../../src/index.ts';
import { catalogRow, DEFAULT_VERSIONS, FakeCache, Harness, ID_A, ID_B, MockSupabase, makeEnv, ORIGIN } from '../helpers.ts';

describe('edge-cached cache_versions()', () => {
  it('reuses cache_versions in isolate memory within CACHE_VERSIONS_TTL and refreshes after expiry', async () => {
    const sb = new MockSupabase();
    const cache = new FakeCache();
    let nowMs = Date.parse('2026-11-07T12:00:00Z');
    let modEvent = 1;
    sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: modEvent } });
    sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
    const env = makeEnv({ CACHE_VERSIONS_TTL: '5' });
    const deps: Deps = { fetch: sb.fetch, cache, now: () => new Date(nowMs) };

    const call = async (path: string) => {
      const pending: Promise<unknown>[] = [];
      const res = await handle(new Request(`${ORIGIN}${path}`), env, { waitUntil: (p) => pending.push(p) }, deps);
      await Promise.all(pending);
      return res;
    };

    const first = await call('/api/catalog/publications?select=id');
    expect(first.status).toBe(200);
    expect(sb.rpcCalls('cache_versions')).toHaveLength(1);
    expect(sb.catalogCalls('publications')).toHaveLength(1);

    // 4 seconds later: still within TTL — zero Supabase calls at all (cache_versions + catalog both hit).
    nowMs += 4000;
    modEvent = 2;
    const second = await call('/api/catalog/publications?select=id');
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(sb.rpcCalls('cache_versions')).toHaveLength(1);
    expect(sb.catalogCalls('publications')).toHaveLength(1);

    // 5 seconds after initial fetch: TTL expired — re-fetches cache_versions, sees modEvent=2, invalidates catalog cache.
    nowMs += 1000;
    const third = await call('/api/catalog/publications?select=id');
    expect(third.status).toBe(200);
    expect(third.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(sb.rpcCalls('cache_versions')).toHaveLength(2);
    expect(sb.catalogCalls('publications')).toHaveLength(2);
  });

  it('reuses cache_versions across cold isolates in the same PoP via caches.default', async () => {
    const sb = new MockSupabase();
    const sharedPopCache = new FakeCache();
    let nowMs = Date.parse('2026-11-07T12:00:00Z');
    sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
    const env = makeEnv({ CACHE_VERSIONS_TTL: '5' });

    const callFromNewIsolate = async (path: string) => {
      const pending: Promise<unknown>[] = [];
      // Distinct fetch closure simulates a separate Worker isolate in the same PoP.
      const isolateDeps: Deps = {
        fetch: (input, init) => sb.fetch(input, init),
        cache: sharedPopCache,
        now: () => new Date(nowMs),
      };
      const res = await handle(new Request(`${ORIGIN}${path}`), env, { waitUntil: (p) => pending.push(p) }, isolateDeps);
      await Promise.all(pending);
      return res;
    };

    expect((await callFromNewIsolate('/api/catalog/publications?select=id')).status).toBe(200);
    expect(sb.rpcCalls('cache_versions')).toHaveLength(1);

    // Cold second isolate 2s later reads both cache_versions and the catalog response from shared caches.default.
    nowMs += 2000;
    const second = await callFromNewIsolate('/api/catalog/publications?select=id');
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(sb.rpcCalls('cache_versions')).toHaveLength(1);
    expect(sb.catalogCalls('publications')).toHaveLength(1);

    // After 5s, a cold isolate refreshes from Supabase.
    nowMs += 4000;
    expect((await callFromNewIsolate('/api/catalog/publications?select=id')).status).toBe(200);
    expect(sb.rpcCalls('cache_versions')).toHaveLength(2);
  });

  it('never caches failed cache_versions lookups even when CACHE_VERSIONS_TTL > 0', async () => {
    const sb = new MockSupabase();
    const cache = new FakeCache();
    const nowMs = Date.parse('2026-11-07T12:00:00Z');
    let fail = true;
    sb.rpc.cache_versions = () => (fail ? new Error('db down') : { body: DEFAULT_VERSIONS });
    sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
    const env = makeEnv({ CACHE_VERSIONS_TTL: '5' });
    const deps: Deps = { fetch: sb.fetch, cache, now: () => new Date(nowMs) };

    const call = async (path: string) => {
      const pending: Promise<unknown>[] = [];
      const res = await handle(new Request(`${ORIGIN}${path}`), env, { waitUntil: (p) => pending.push(p) }, deps);
      await Promise.all(pending);
      return res;
    };

    expect((await call('/api/catalog/publications?select=id')).status).toBe(503);
    fail = false;
    expect((await call('/api/catalog/publications?select=id')).status).toBe(200);
    expect(sb.rpcCalls('cache_versions')).toHaveLength(2);
  });
});

describe('edge caching for catalog, lookup, and preview APIs', () => {
  it('caches GET /api/catalog/* per query/header tuple, skips HEAD/206/5xx, and invalidates on moderation', async () => {
    const h = new Harness();
    let modEvent = 1;
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: modEvent } });
    h.sb.catalog.publications = () => ({ body: [{ id: ID_A }], headers: { 'Content-Range': '0-0/1' } });

    const first = await h.call('/api/catalog/publications?select=id&limit=10');
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=15, s-maxage=30, stale-while-revalidate=60');
    expect(first.headers.get('X-Sciscape-Cache')).toBeNull();

    const second = await h.call('/api/catalog/publications?select=id&limit=10');
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(second.headers.get('Content-Range')).toBe('0-0/1');
    expect(h.sb.catalogCalls('publications')).toHaveLength(1);

    // Different Prefer header produces a distinct cache entry.
    const withCount = await h.call('/api/catalog/publications?select=id&limit=10', { headers: { Prefer: 'count=exact' } });
    expect(withCount.status).toBe(200);
    expect(withCount.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(h.sb.catalogCalls('publications')).toHaveLength(2);

    // 206 Partial Content is never stored in caches.default.
    h.sb.catalog.publications = () => ({ status: 206, body: [{ id: ID_A }], headers: { 'Content-Range': '0-0/10' } });
    const partial1 = await h.call('/api/catalog/publications?select=id', { headers: { Range: '0-0' } });
    const partial2 = await h.call('/api/catalog/publications?select=id', { headers: { Range: '0-0' } });
    expect(partial1.status).toBe(206);
    expect(partial1.headers.get('Cache-Control')).toBe('no-store');
    expect(partial2.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(h.sb.catalogCalls('publications')).toHaveLength(4);

    // Moderation bump invalidates the cached catalog entry immediately.
    h.sb.catalog.publications = () => ({ body: [] });
    modEvent = 2;
    const afterBlock = await h.call('/api/catalog/publications?select=id&limit=10');
    expect(afterBlock.status).toBe(200);
    expect(afterBlock.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(await afterBlock.json()).toEqual([]);
  });

  it('caches non-empty /api/publications/{id}/sources, keeps empty lists uncached, and invalidates on block', async () => {
    const h = new Harness();
    let modEvent = 1;
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: modEvent } });
    h.sb.rpc.lookup_sources = (p) => ({
      body: { descriptors: p.get('id') === ID_A ? ['https://a.example/sci/archive.json'] : [] },
    });

    const hit1 = await h.call(`/api/publications/${ID_A}/sources`);
    const hit2 = await h.call(`/api/publications/${ID_A}/sources`);
    expect(hit1.status).toBe(200);
    expect(hit1.headers.get('Cache-Control')).toBe('public, max-age=15, s-maxage=30, stale-while-revalidate=60');
    expect(hit2.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('lookup_sources')).toHaveLength(1);

    // Empty descriptor lists stay uncached so new lookup-only mirrors appear immediately.
    const empty1 = await h.call(`/api/publications/${ID_B}/sources`);
    const empty2 = await h.call(`/api/publications/${ID_B}/sources`);
    expect(empty1.headers.get('Cache-Control')).toBe('no-store');
    expect(empty2.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(h.sb.rpcCalls('lookup_sources')).toHaveLength(3);

    // Moderation bump invalidates ID_A immediately.
    modEvent = 2;
    h.sb.rpc.lookup_sources = () => ({ body: { descriptors: [] } });
    const afterBlock = await h.call(`/api/publications/${ID_A}/sources`);
    expect(afterBlock.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(await afterBlock.json()).toEqual({ descriptors: [] });
  });

  it('caches /api/publications/{id}/timestamps and invalidates when a new timestamp proof arrives', async () => {
    const h = new Harness();
    let proofId = 10;
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, latest_timestamp_proof_id: proofId } });
    let payload = new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]);
    h.sb.rpc.timestamp_file = () => ({ body: Buffer.from(payload).toString('base64') });

    const first = await h.call(`/api/publications/${ID_A}/timestamps`);
    const second = await h.call(`/api/publications/${ID_A}/timestamps`);
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    expect(second.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('timestamp_file')).toHaveLength(1);

    proofId = 11;
    payload = new Uint8Array([0x30, 0x04, 0x02, 0x02, 0x00, 0x01]);
    const refreshed = await h.call(`/api/publications/${ID_A}/timestamps`);
    expect(refreshed.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(new Uint8Array(await refreshed.arrayBuffer())).toEqual(payload);
    expect(h.sb.rpcCalls('timestamp_file')).toHaveLength(2);
  });
});
