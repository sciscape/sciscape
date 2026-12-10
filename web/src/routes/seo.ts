/** `robots.txt`, the sitemap index, and publication sitemap shards. */
import { cached, cacheKey, cacheTag } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { escapeHtml } from '../html/html.ts';
import { textResponse } from '../http.ts';
import { DIGEST_RE } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

export const SITEMAP_MAX_URLS = 50_000;
export const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;
const XML = 'application/xml; charset=utf-8';

export function robotsTxt(origin: string): string {
  // Restrict only the catalog's search/filter URLs. In particular, do not block
  // all query strings: the all-time newest feed uses range=all and cursor links
  // to expose older publications, and static assets use version parameters.
  const filters = [
    'q',
    'campaign',
    'contributions_only',
    'prefix',
    'scheme',
    'code',
    'account',
    'domain',
    'key',
    'publisher',
    'tag',
    'subject',
    'add_tag',
    'sort',
  ];
  const rules = [
    'Allow: /',
    'Disallow: /api/catalog/',
    'Disallow: /api/submit/',
    ...filters.map((name) => `Disallow: /?*${name}=`),
    'Disallow: /?*range=24h',
    'Disallow: /?*range=7d',
  ].join('\n');
  return `# sciscape. Crawl publications and the all-time newest feed, not search/filter combinations.
User-agent: Googlebot
${rules}

User-agent: OAI-SearchBot
${rules}

User-agent: *
${rules}

Sitemap: ${origin}/sitemap.xml
`;
}

function unavailableXml(): Response {
  const r = textResponse('Sitemap temporarily unavailable\n', 'text/plain; charset=utf-8', 'no-store', 503);
  r.headers.set('Retry-After', '60');
  return r;
}

function lastmod(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function sitemapIndexRoute(config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const sb = new Supabase(config, deps);
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailableXml();
    throw error;
  }
  return cached(deps, ctx, cacheKey(config.origin, tag, 'sitemap.xml'), config.htmlTtl, 'public, max-age=0, must-revalidate', async () => {
    let shards: unknown;
    try {
      shards = await sb.rpc('sitemap_shards');
    } catch (error) {
      if (error instanceof UpstreamError) return unavailableXml();
      throw error;
    }
    if (!Array.isArray(shards)) return unavailableXml();
    const entries = shards
      .filter(
        (s): s is { part: number; count: number; lastmod?: unknown } =>
          !!s &&
          typeof s === 'object' &&
          Number.isSafeInteger((s as { part?: unknown }).part) &&
          Number((s as { count?: unknown }).count) > 0,
      )
      .map((s) => {
        const mod = lastmod(s.lastmod);
        return `  <sitemap><loc>${escapeHtml(`${config.origin}/sitemaps/publications-${s.part}.xml`)}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</sitemap>`;
      });
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}${entries.length ? '\n' : ''}</sitemapindex>\n`;
    return textResponse(xml, XML, 'no-cache');
  });
}

export async function sitemapShardRoute(partText: string, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  if (!/^(0|[1-9][0-9]{0,5})$/.test(partText)) return textResponse('Not found\n', 'text/plain; charset=utf-8', 'no-store', 404);
  const part = Number(partText);
  const sb = new Supabase(config, deps);
  let tag: string;
  try {
    tag = await cacheTag(sb, ctx);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailableXml();
    throw error;
  }
  return cached(
    deps,
    ctx,
    cacheKey(config.origin, tag, `sitemap-${part}`),
    config.htmlTtl,
    'public, max-age=0, must-revalidate',
    async () => {
      const urls: string[] = [];
      let bytes = 0;
      try {
        // PostgREST caps each response at max_rows, so read the shard in ordered pages.
        const pageSize = Math.min(config.sitemapPageSize, SITEMAP_MAX_URLS);
        for (let offset = 0; offset < SITEMAP_MAX_URLS; offset += pageSize) {
          const limit = Math.min(pageSize, SITEMAP_MAX_URLS - offset);
          const rows = await sb.rpc('sitemap_entries', { part: String(part) }, [
            ['order', 'accepted_at.asc,id.asc'],
            ['limit', String(limit)],
            ['offset', String(offset)],
          ]);
          if (!Array.isArray(rows)) throw new UpstreamError('invalid sitemap_entries');
          for (const row of rows as { id?: unknown; accepted_at?: unknown }[]) {
            if (typeof row?.id !== 'string' || !DIGEST_RE.test(row.id)) continue;
            const mod = lastmod(row.accepted_at);
            const entry = `  <url><loc>${config.origin}/p/${row.id}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`;
            bytes += entry.length + 1;
            if (urls.length >= SITEMAP_MAX_URLS || bytes > SITEMAP_MAX_BYTES - 200) break;
            urls.push(entry);
          }
          if (rows.length < limit) break;
        }
      } catch (error) {
        if (error instanceof UpstreamError) return unavailableXml();
        throw error;
      }
      if (urls.length === 0) return textResponse('Not found\n', 'text/plain; charset=utf-8', 'no-store', 404);
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
      return textResponse(xml, XML, 'no-cache');
    },
  );
}
