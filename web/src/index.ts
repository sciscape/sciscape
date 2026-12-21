/** Sciscape Worker entry: routing for the descriptor, APIs, HTML pages, and search discovery. */
import { type Config, ConfigError, type Deps, type Env, type ExecutionContextLike, loadConfig, publicOrigin } from './env.ts';
import { html } from './html/html.ts';
import { messagePage } from './html/layout.ts';
import {
  forHead,
  htmlResponse,
  jsonError,
  jsonResponse,
  methodNotAllowed,
  optionsResponse,
  redirect,
  serviceUnavailable,
  setCors,
  textResponse,
} from './http.ts';
import { aboutPage } from './routes/about.ts';
import { agentsRoute } from './routes/agents.ts';
import {
  catalogRoute,
  descriptorRoute,
  policyRoute,
  protocolRoute,
  revocationRoute,
  shortLinkRoute,
  sourcesRoute,
  submitRoute,
  timestampsRoute,
} from './routes/api.ts';
import { callsRoute } from './routes/calls.ts';
import { campaignPreviewRoute } from './routes/campaign-preview.ts';
import { campaignsRoute } from './routes/campaigns.ts';
import { campaignDetailApiRoute, campaignSuggestionsApiRoute, campaignsListApiRoute } from './routes/campaigns-api.ts';
import { docsPage } from './routes/docs.ts';
import { gaiaDr4Route } from './routes/gaia-dr4.ts';
import { homeRoute, unavailable } from './routes/home.ts';
import { landscapeRoute } from './routes/landscape.ts';
import { pdfRoute } from './routes/pdf.ts';
import { publicationRoute } from './routes/publication.ts';
import { publicationFileRoute } from './routes/publication-file.ts';
import { readerRoute } from './routes/reader.ts';
import { searchApiRoute } from './routes/search-api.ts';
import { robotsTxt, sitemapIndexRoute, sitemapShardRoute } from './routes/seo.ts';
import { syncSearchModeration } from './search-control.ts';
import { syncSearchIndex } from './search-sync.ts';

const defaultFetch: Deps['fetch'] = (input, init) => fetch(input, init);

function defaultDeps(): Deps {
  const cacheStorage = (globalThis as { caches?: { default?: Deps['cache'] } }).caches;
  return {
    fetch: defaultFetch,
    cache: cacheStorage?.default ?? null,
    now: () => new Date(),
  };
}

function assetVersionOf(env: Env): string {
  return (env.SCISCAPE_COMMIT ?? 'dev').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'dev';
}

function htmlMethodCheck(request: Request): Response | null {
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  const r = textResponse('Method not allowed\n', 'text/plain; charset=utf-8', 'no-store', 405);
  r.headers.set('Allow', 'GET, HEAD');
  return r;
}

async function notFound(request: Request, env: Env): Promise<Response> {
  if (env.ASSETS) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    await asset.body?.cancel();
  }
  const body = messagePage({
    title: 'Not found',
    heading: 'Page not found',
    body: html`<p><a href="/">Return to the catalog</a></p>`,
    assetVersion: assetVersionOf(env),
  });
  return htmlResponse(body, { status: 404, noindex: true, cacheControl: 'no-store' });
}

function isStaticAssetPath(path: string): boolean {
  return (
    path.startsWith('/assets/') ||
    path.startsWith('/fonts/') ||
    path.startsWith('/icons/') ||
    path.startsWith('/images/') ||
    path === '/favicon.svg' ||
    path === '/favicon-alt.svg' ||
    path === '/favicon-32.png' ||
    path === '/apple-touch-icon.png' ||
    path === '/paper-worker.js'
  );
}

async function route(request: Request, env: Env, ctx: ExecutionContextLike, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  // Canonicalize the production alias before routing or contacting the backend.
  if (url.hostname === 'www.sciscape.io') {
    url.protocol = 'https:';
    url.hostname = 'sciscape.io';
    url.port = '';
    return redirect(url.href, 308);
  }
  const path = url.pathname;
  // Short-circuit static assets immediately instead of falling through all dynamic routes.
  if (env.ASSETS && isStaticAssetPath(path)) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    await asset.body?.cancel();
  }
  let configCache: Config | null = null;
  const config = (): Config => {
    configCache ??= loadConfig(env);
    return configCache;
  };

  if (path === '/.well-known/sci/index.json') return descriptorRoute(request, publicOrigin(env));
  if (path === '/AGENTS.md' || path === '/agents' || path === '/taste' || path.startsWith('/agents/') || path.startsWith('/md/')) {
    const guide = agentsRoute(request, path, publicOrigin(env), assetVersionOf(env));
    if (guide) return guide;
  }
  if (path === '/about') {
    return (
      htmlMethodCheck(request) ?? htmlResponse(aboutPage(publicOrigin(env), assetVersionOf(env)), { cacheControl: 'public, max-age=300' })
    );
  }

  if (path.startsWith('/api/')) {
    if (path === '/api/version') {
      return htmlMethodCheck(request) ?? jsonResponse({ commit: assetVersionOf(env) }, 200, 'no-store');
    }
    if (path === '/api/policy') return policyRoute(request, publicOrigin(env), assetVersionOf(env));
    if (path === '/api/protocol') return protocolRoute(request, publicOrigin(env), assetVersionOf(env));
    if (path === '/api/docs') {
      if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
      if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
      const r = htmlResponse(docsPage(publicOrigin(env), assetVersionOf(env)), { cacheControl: 'public, max-age=300' });
      setCors(r.headers);
      return r;
    }
    if (path === '/api/search') return searchApiRoute(request, url, config, deps, ctx);
    if (path === '/api/campaigns') return campaignsListApiRoute(request, url, config, deps, ctx);
    if (path === '/api/campaigns/suggestions') return campaignSuggestionsApiRoute(request, url, config, deps, ctx);
    const campaignPreview = /^\/api\/campaigns\/([^/]+)\/preview$/.exec(path);
    if (campaignPreview) return campaignPreviewRoute(request, campaignPreview[1] ?? '', config, deps, ctx);
    const campaignDetail = /^\/api\/campaigns\/([^/]+)$/.exec(path);
    if (campaignDetail) return campaignDetailApiRoute(request, url, campaignDetail[1] ?? '', config, deps, ctx);
    const submit = /^\/api\/submit\/([a-z_]+)$/.exec(path);
    if (submit) return submitRoute(request, submit[1] ?? '', config, deps);
    const catalog = /^\/api\/catalog\/([a-z_]+)$/.exec(path);
    if (catalog) return catalogRoute(request, url, catalog[1] ?? '', config, deps, ctx);
    const shortLink = /^\/api\/publications\/([^/]+)\/short-link$/.exec(path);
    if (shortLink) return shortLinkRoute(request, shortLink[1] ?? '', config, deps);
    const sources = /^\/api\/publications\/([^/]+)\/sources$/.exec(path);
    if (sources) return sourcesRoute(request, sources[1] ?? '', config, deps, ctx);
    const timestamps = /^\/api\/publications\/([^/]+)\/timestamps$/.exec(path);
    if (timestamps) return timestampsRoute(request, timestamps[1] ?? '', config, deps, ctx);
    const revocation = /^\/api\/keys\/([^/]+)\/revocation\/([^/]+)$/.exec(path);
    if (revocation) return revocationRoute(request, revocation[1] ?? '', revocation[2] ?? '', config, deps);
    return jsonError(404, 'not_found', 'Unknown API route');
  }

  if (path === '/') {
    return htmlMethodCheck(request) ?? homeRoute(url, config(), deps, ctx);
  }
  if (path === '/calls' || path === '/md/CALLS.md') return callsRoute(request, path, publicOrigin(env), assetVersionOf(env));
  if (path === '/campaigns') return htmlMethodCheck(request) ?? campaignsRoute(url, config(), deps, ctx);
  if (path === '/gaia-dr4') return htmlMethodCheck(request) ?? gaiaDr4Route(config(), deps);
  if (path === '/dr4') return htmlMethodCheck(request) ?? redirect('/gaia-dr4', 301);
  if (path.startsWith('/pdf/')) {
    return htmlMethodCheck(request) ?? pdfRoute(url, path.slice(5), config(), deps);
  }
  const publicationFile = /^\/p\/([^/]+)\/(.+)$/.exec(path);
  if (publicationFile) return publicationFileRoute(request, url, publicationFile[1] ?? '', publicationFile[2] ?? '', config(), deps, ctx);
  if (path.startsWith('/p/')) {
    const segment = path.slice(3);
    return htmlMethodCheck(request) ?? publicationRoute(url, segment, config(), deps, ctx);
  }
  const landscape = /^\/landscape(?:\/([a-z0-9-]+))?\/?$/.exec(path);
  if (landscape) {
    const response = htmlMethodCheck(request) ?? landscapeRoute(url, landscape[1] ?? '', publicOrigin(env), assetVersionOf(env));
    if (response) return response;
  }
  if (path === '/reader') {
    return htmlMethodCheck(request) ?? readerRoute(url, config, assetVersionOf(env), deps);
  }
  if (path === '/robots.txt') {
    return htmlMethodCheck(request) ?? textResponse(robotsTxt(publicOrigin(env)), 'text/plain; charset=utf-8', 'public, max-age=3600');
  }
  if (path === '/sitemap.xml') return htmlMethodCheck(request) ?? sitemapIndexRoute(config(), deps, ctx);
  const shard = /^\/sitemaps\/publications-([0-9]+)\.xml$/.exec(path);
  if (shard) return htmlMethodCheck(request) ?? sitemapShardRoute(shard[1] ?? '', config(), deps, ctx);

  return notFound(request, env);
}

/** Request handler with injectable dependencies (used directly by tests). */
export async function handle(request: Request, env: Env, ctx: ExecutionContextLike, deps: Deps = defaultDeps()): Promise<Response> {
  if (env.SCISCAPE_ENVIRONMENT === 'development') deps = { ...deps, cache: null };
  const isApi = (() => {
    const p = new URL(request.url).pathname;
    return p.startsWith('/api/') || p.startsWith('/.well-known/');
  })();
  try {
    return forHead(request, await route(request, env, ctx, deps));
  } catch (error) {
    // Never expose internal details; configuration problems and bugs both become 503.
    console.error('sciscape worker error', error instanceof ConfigError ? error.message : error);
    if (isApi) return forHead(request, serviceUnavailable());
    try {
      return forHead(request, unavailable({ assetVersion: assetVersionOf(env) } as Config, 'This page'));
    } catch {
      return new Response('Service unavailable\n', { status: 503 });
    }
  }
}

export default {
  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    const db = env.SEARCH_INDEX;
    if (!db) return;
    const config = loadConfig(env);
    const get = (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init);
    if (event.cron === '* * * * *') await syncSearchModeration(db, config, get);
    else await syncSearchIndex(db, config, get);
  },
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return handle(request, env, ctx);
  },
};
