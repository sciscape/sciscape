import type { SearchDatabase } from './search-index.ts';

/** Worker bindings, configuration, and injectable dependencies. */

export interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

/** The subset of the Workers Cache API used here (`caches.default`). */
export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface Env {
  /** Supabase project URL, e.g. https://<ref>.supabase.co. */
  SUPABASE_URL?: string;
  /** Public origin of this deployment, e.g. https://sciscape.io (no trailing slash). */
  PUBLIC_ORIGIN?: string;
  /** Secret: Supabase anon (publishable) key. */
  SUPABASE_ANON_KEY?: string;
  /** Secret: shared secret for Edge Functions (X-Sciscape-Gateway-Secret). */
  SCISCAPE_GATEWAY_SECRET?: string;
  SCISCAPE_ENVIRONMENT?: string;
  SCISCAPE_COMMIT?: string;
  /** Seconds a rendered page may be served from the edge cache (default 300). */
  HTML_CACHE_TTL?: string;
  /** Seconds `cache_versions()` may be reused at the edge (default 0; e.g. 5 in production). */
  CACHE_VERSIONS_TTL?: string;
  /** Rows per sitemap RPC page; must not exceed PostgREST max_rows (default 1000). */
  SITEMAP_PAGE_SIZE?: string;
  ASSETS?: AssetsBinding;
  SEARCH_INDEX?: SearchDatabase;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Deps {
  fetch: (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
  cache: CacheLike | null;
  now: () => Date;
}

export class ConfigError extends Error {}

export interface Config {
  origin: string;
  supabaseUrl: string;
  anonKey: string;
  gatewaySecret: string;
  htmlTtl: number;
  cacheVersionsTtl: number;
  homepageSnapshot: boolean;
  searchIndex?: SearchDatabase;
  sitemapPageSize: number;
  assetVersion: string;
}

function isLocalHttp(url: URL): boolean {
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
}

/** Parse a configured origin: https (or http on loopback for development), no path. */
function parseOrigin(value: string | undefined, name: string): string {
  if (!value) throw new ConfigError(`${name} is not configured`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} is not a URL`);
  }
  if (url.protocol !== 'https:' && !isLocalHttp(url)) throw new ConfigError(`${name} must use https`);
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new ConfigError(`${name} must be a bare origin`);
  }
  return url.origin;
}

function positiveInt(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

function nonNegativeInt(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
}

/** Public origin only (for routes that need no Supabase access). */
export function publicOrigin(env: Env): string {
  return parseOrigin(env.PUBLIC_ORIGIN, 'PUBLIC_ORIGIN');
}

export function loadConfig(env: Env): Config {
  const anonKey = env.SUPABASE_ANON_KEY ?? '';
  if (!anonKey) throw new ConfigError('SUPABASE_ANON_KEY is not configured');
  return {
    origin: publicOrigin(env),
    supabaseUrl: parseOrigin(env.SUPABASE_URL, 'SUPABASE_URL'),
    anonKey,
    gatewaySecret: env.SCISCAPE_GATEWAY_SECRET ?? '',
    htmlTtl: positiveInt(env.HTML_CACHE_TTL, 300, 3600),
    cacheVersionsTtl: nonNegativeInt(env.CACHE_VERSIONS_TTL, 0, 60),
    homepageSnapshot: env.SCISCAPE_ENVIRONMENT !== 'development',
    searchIndex: env.SEARCH_INDEX,
    sitemapPageSize: positiveInt(env.SITEMAP_PAGE_SIZE, 1000, 50000),
    assetVersion: (env.SCISCAPE_COMMIT ?? 'dev').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'dev',
  };
}
