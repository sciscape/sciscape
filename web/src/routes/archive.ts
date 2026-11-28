/** Crawlable publication archive, grouped by UTC catalog admission date. */
import { cached, cacheKey, cacheTag } from '../cache.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { html, type SafeHtml } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { htmlResponse, redirect } from '../http.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { unavailable } from './home.ts';

const ARCHIVE = '/archive';
const ROUTE = /^\/archive(?:\/(\d{4}-\d{2}-\d{2})(?:\/([1-9][0-9]{0,8}))?)?\/?$/;
const UTC_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'long' });

function validDay(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  return !day.startsWith('0000-') && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function label(day: string): string {
  return UTC_DATE.format(new Date(`${day}T00:00:00Z`));
}

function dayPath(day: string, pageNumber = 1): string {
  return pageNumber === 1 ? `${ARCHIVE}/${day}` : `${ARCHIVE}/${day}/${pageNumber}`;
}

function notFound(config: Config): Response {
  const body = messagePage({
    title: 'Archive page not found',
    heading: 'Archive page not found',
    body: html`<p><a href="${ARCHIVE}">Browse publications by date</a></p>`,
    assetVersion: config.assetVersion,
  });
  return htmlResponse(body, { status: 404, noindex: true, cacheControl: 'no-store' });
}

function archivePage(config: Config, path: string, title: string, description: string, body: SafeHtml): Response {
  return htmlResponse(
    page({
      title: `${title} · sciscape`,
      description,
      canonical: `${config.origin}${path}`,
      page: 'archive',
      assetVersion: config.assetVersion,
      body: html`<section id="content" class="message publication-archive"><h1>${title}</h1>${body}</section>`,
    }),
  );
}

async function archiveIndex(config: Config, sb: Supabase): Promise<Response> {
  const days = await sb.rpc('publication_archive_days');
  if (!Array.isArray(days)) throw new UpstreamError('invalid publication archive days');
  const links = days.map((row: { day?: unknown; count?: unknown }) => {
    if (
      typeof row?.day !== 'string' ||
      !validDay(row.day) ||
      typeof row.count !== 'number' ||
      !Number.isSafeInteger(row.count) ||
      row.count < 1
    ) {
      throw new UpstreamError('invalid publication archive day');
    }
    return html`<li><a href="${dayPath(row.day)}"><time datetime="${row.day}">${label(row.day)}</time></a> <span>(${row.count.toLocaleString('en-US')})</span></li>`;
  });
  return archivePage(
    config,
    ARCHIVE,
    'Publication archive',
    'Browse Sciscape publications by the date they entered the catalog.',
    html`<p>Browse by catalog admission date (UTC).</p>${links.length ? html`<ul>${links}</ul>` : html`<p>There are no publications to browse.</p>`}`,
  );
}

async function archiveDay(config: Config, sb: Supabase, day: string, pageNumber: number): Promise<Response> {
  const result = (await sb.rpc('publication_archive_page', { day, page: String(pageNumber) })) as {
    pages?: unknown;
    papers?: unknown;
  } | null;
  if (typeof result?.pages !== 'number' || !Number.isSafeInteger(result.pages) || result.pages < 0 || !Array.isArray(result.papers)) {
    throw new UpstreamError('invalid publication archive page');
  }
  const { pages, papers } = result;
  if (pageNumber > pages) return notFound(config);
  if (!papers.length) throw new UpstreamError('empty publication archive page');
  const links = papers.map((row: { id?: unknown; title?: unknown }) => {
    if (typeof row?.id !== 'string' || !DIGEST_RE.test(row.id)) throw new UpstreamError('invalid publication archive link');
    const title = typeof row.title === 'string' && row.title ? row.title : row.id;
    return html`<li><a href="${publicationPath(row.id)}"><bdi>${title}</bdi></a></li>`;
  });
  const jumpLinks =
    pageNumber === 1 && pages > 1
      ? html`<nav class="archive-pagination" aria-label="Archive pages">${Array.from(
          { length: pages - 1 },
          (_, index) => html`<a href="${dayPath(day, index + 2)}" aria-label="Page ${index + 2}">${index + 2}</a>`,
        )}</nav>`
      : html``;
  const date = label(day);
  const title = `Publications added ${date}${pageNumber === 1 ? '' : ` · Page ${pageNumber}`}`;
  return archivePage(
    config,
    dayPath(day, pageNumber),
    title,
    `Browse Sciscape publications added to the catalog on ${date}${pageNumber === 1 ? '.' : `, page ${pageNumber}.`}`,
    html`<p><a href="${ARCHIVE}">Browse all dates</a>${pageNumber > 1 ? html` · <a href="${dayPath(day)}">First page for this date</a>` : ''}</p>
<ul>${links}</ul>
${jumpLinks}
${pageNumber > 1 && pageNumber < pages ? html`<p><a href="${dayPath(day, pageNumber + 1)}" rel="next">Next page</a></p>` : ''}`,
  );
}

export async function publicationArchiveRoute(path: string, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const match = ROUTE.exec(path);
  if (!match || (match[1] && !validDay(match[1]))) return notFound(config);
  const [, day, pageText] = match;
  const pageNumber = pageText ? Number(pageText) : 1;
  const canonicalPath = day ? dayPath(day, pageNumber) : ARCHIVE;
  if (path !== canonicalPath) return redirect(canonicalPath, 308);

  const sb = new Supabase(config, deps);
  try {
    const tag = await cacheTag(sb);
    return await cached(deps, ctx, cacheKey(config.origin, tag, canonicalPath), config.htmlTtl, 'no-cache', () =>
      day ? archiveDay(config, sb, day, pageNumber) : archiveIndex(config, sb),
    );
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config, 'The publication archive');
    throw error;
  }
}
