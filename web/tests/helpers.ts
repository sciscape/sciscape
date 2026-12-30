/** Test doubles: a mocked Supabase (PostgREST + Edge Functions) behind an injectable fetch, and a fake edge cache. */
import type { CacheLike, Deps, Env } from '../src/env.ts';
import { handle } from '../src/index.ts';

export const ORIGIN = 'https://sciscape.test';
export const SUPABASE = 'https://db.example.supabase.co';
export const ANON = 'anon-test-key';
export const SECRET = 'gateway-test-secret';

export const ID_A = 'a'.repeat(64);
export const ID_B = 'b'.repeat(64);
export const ID_C = `c${'0'.repeat(63)}`;
export const KEY_X = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA';

export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    SUPABASE_URL: SUPABASE,
    PUBLIC_ORIGIN: ORIGIN,
    SUPABASE_ANON_KEY: ANON,
    SCISCAPE_GATEWAY_SECRET: SECRET,
    SCISCAPE_COMMIT: 'test',
    ...overrides,
  };
}

export interface Recorded {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string>; raw?: BodyInit | null } | Error;
type RpcHandler = (params: URLSearchParams, request: Recorded) => Reply;
type CatalogHandler = (params: URLSearchParams, request: Recorded) => Reply;
type FunctionHandler = (request: Recorded) => Reply;

export const DEFAULT_VERSIONS = {
  moderation_event_id: 1,
  latest_admission_at: '2026-11-07T12:00:00+00:00',
  latest_revocation_at: null,
  latest_claim_check_at: null,
};

export class MockSupabase {
  readonly requests: Recorded[] = [];
  rpc: Record<string, RpcHandler> = {
    cache_versions: () => ({ body: DEFAULT_VERSIONS }),
    campaign_branch_papers: () => ({ body: { papers: [] } }),
    campaign_member_papers: () => ({ body: { papers: [] } }),
    campaign_member_previews: () => ({ body: { counts: { included: 0, contributed: 0, total: 0 }, groups: [] } }),
    campaign_catalog: () => ({ body: [] }),
    campaign_directory_page: () => ({ body: { as_of: '2026-11-07T12:00:00Z', rows: [] } }),
    campaign_fields: () => ({ body: [] }),
    catalog_contributors: () => ({ body: [] }),
    campaign_field_activity: () => ({ body: { hours: 24, fields: [] } }),
    campaign_info: () => ({ body: null }),
    campaign_tree: () => ({ body: { rows: [], partial: false } }),
    prefix_lookup: () => ({ body: { matches: [], has_more: false } }),
    search_catalog: (params, request) => this.catalog.publications?.(params, request) ?? { body: [] },
  };
  catalog: Record<string, CatalogHandler> = {
    totals: () => ({ body: [{ publications: 3, citations: 5, updated_at: '2026-11-07T12:00:00+00:00' }] }),
  };
  functions: Record<string, FunctionHandler> = {};
  /** Requests to any other host fail like a network error. */

  fetch = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
    const rec: Recorded = { url, method: request.method, headers: request.headers, body };
    this.requests.push(rec);
    if (url.origin !== SUPABASE) throw new TypeError(`unexpected host ${url.origin}`);
    let reply: Reply | undefined;
    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(url.pathname);
    const view = /^\/rest\/v1\/([a-z_]+)$/.exec(url.pathname);
    const fn = /^\/functions\/v1\/([a-z-]+)$/.exec(url.pathname);
    if (rpc?.[1]) {
      const params = new URLSearchParams(url.searchParams);
      if (body) {
        for (const [key, value] of Object.entries(JSON.parse(body))) params.set(key, JSON.stringify(value));
      }
      reply = this.rpc[rpc[1]]?.(params, rec);
    } else if (view?.[1]) reply = this.catalog[view[1]]?.(url.searchParams, rec) ?? { body: [] };
    else if (fn?.[1]) reply = this.functions[fn[1]]?.(rec);
    if (reply === undefined)
      return new Response('{"message":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    if (reply instanceof Error) throw reply;
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', ...(reply.headers ?? {}) });
    const payload = reply.raw !== undefined ? reply.raw : JSON.stringify(reply.body ?? null);
    return new Response(request.method === 'HEAD' ? null : payload, { status: reply.status ?? 200, headers });
  };

  /** Catalog feed searches, leaving out the front page's "most interesting this week" query. */
  feedSearches(): Recorded[] {
    return this.rpcCalls('search_catalog').filter((r) => {
      const p = r.body ? (JSON.parse(r.body).p ?? {}) : {};
      return !(p.sort === 'rated' && typeof p.since === 'string' && Object.keys(p).length === 4);
    });
  }

  rpcCalls(fn: string): Recorded[] {
    return this.requests.filter((r) => r.url.pathname === `/rest/v1/rpc/${fn}`);
  }

  catalogCalls(view: string): Recorded[] {
    return this.requests.filter((r) => r.url.pathname === `/rest/v1/${view}`);
  }
}

export class FakeCache implements CacheLike {
  readonly store = new Map<string, Response>();
  async match(request: Request): Promise<Response | undefined> {
    const hit = this.store.get(request.url);
    return hit ? hit.clone() : undefined;
  }
  async put(request: Request, response: Response): Promise<void> {
    this.store.set(request.url, response.clone());
  }
}

export class Harness {
  readonly sb = new MockSupabase();
  readonly cache = new FakeCache();
  readonly pending: Promise<unknown>[] = [];
  env: Env = makeEnv();

  deps(): Deps {
    return { fetch: this.sb.fetch, cache: this.cache, now: () => new Date('2026-11-07T12:00:00Z') };
  }

  async call(path: string, init: RequestInit & { ip?: string } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.ip) headers.set('CF-Connecting-IP', init.ip);
    const request = new Request(`${ORIGIN}${path}`, { ...init, headers });
    const response = await handle(request, this.env, { waitUntil: (p) => this.pending.push(p) }, this.deps());
    await Promise.all(this.pending.splice(0));
    return response;
  }
}

export function catalogRow(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    public_key: { kty: 'OKP', crv: 'Ed25519', x: KEY_X },
    title: `Title ${id.slice(0, 4)}`,
    abstract: 'An abstract about neural decoding.',
    categories: [{ scheme: 'arxiv', code: 'cs.LG' }],
    keywords: ['decoding'],
    display: [],
    accepted_at: '2026-11-07T12:00:00.123456+00:00',
    admission_accounts: [{ type: 'domain', id: 'lab.example' }],
    current_accounts: [{ type: 'domain', id: 'lab.example' }],
    association_checked_at: '2026-11-07T12:00:00+00:00',
    revoked: false,
    descriptors: ['https://archive.example/.well-known/sci/archive.json'],
    source_status: [{ descriptor: 'https://archive.example/.well-known/sci/archive.json', status: 'ok', checked_at: null }],
    citing_publications: 2,
    citing_publications_24h: 1,
    citing_publications_48h: 1,
    citing_publications_7d: 2,
    ...overrides,
  };
}
