/** A campaign is a catalog publication with the signed charter category. */
import { decodeCursor, encodeCursor, type Position } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { asCategories, keyX } from '../html/components.ts';
import { formatTime, html, plural } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

const CHARTER = { scheme: 'sci-campaign', code: 'charter' };
const DIRECTORY_SIZE = 25;
const FEATURED_MINIMUM = 10;

export function isCampaignCharter(row: Record<string, unknown>): boolean {
  return row.revoked !== true && asCategories(row.categories).some((c) => c.scheme === CHARTER.scheme && c.code === CHARTER.code);
}

function olderThan(after?: Position | null): [string, string][] {
  if (!after) return [];
  return [['or', `(accepted_at.lt.${after.accepted_at},and(accepted_at.eq.${after.accepted_at},id.lt.${after.id}))`]];
}

function loadCharters(sb: Supabase, limit: number, extra: [string, string][]) {
  return sb.catalog('publications', [
    ['select', 'id,title,abstract,accepted_at,citing_publications'],
    ['categories', `cs.${JSON.stringify([CHARTER])}`],
    ['revoked', 'eq.false'],
    ['order', 'accepted_at.desc,id.desc'],
    ['limit', String(limit)],
    ...extra,
  ]);
}

export function featuredCharters(sb: Supabase) {
  return loadCharters(sb, 3, [['citing_publications', `gte.${FEATURED_MINIMUM}`]]);
}

export function citingPapers(sb: Supabase, id: string, limit: number, after?: Position | null) {
  return sb.catalog('publications', [
    ['select', 'id,title,accepted_at,public_key,mentions:citations!inner()'],
    ['mentions.target_key', `eq.sci:sha256:${id}`],
    ['order', 'accepted_at.desc,id.desc'],
    ['limit', String(limit)],
    ...olderThan(after),
  ]);
}

function nextPaperCursor(row: Record<string, unknown>): string {
  if (typeof row.accepted_at !== 'string' || typeof row.id !== 'string' || !DIGEST_RE.test(row.id)) {
    throw new UpstreamError('Invalid publication page boundary');
  }
  return encodeCursor({}, 'latest', { id: row.id, accepted_at: row.accepted_at });
}

function charterList(rows: Record<string, unknown>[], summaries: boolean) {
  return html`<ul class="charter-list">${rows.map(
    (r) => html`<li><a href="${publicationPath(String(r.id))}">${String(r.title)}</a>
<span class="small muted">${plural(Number(r.citing_publications), 'citing paper', 'citing papers')}</span>${summaries ? html`<p>${String(r.abstract)}</p>` : ''}</li>`,
  )}</ul>`;
}

export function campaignSidebar(rows: Record<string, unknown>[] | null) {
  return html`<section class="charter-sidebar"><h2><a href="/campaigns">Research campaigns</a></h2>${rows?.length ? charterList(rows, false) : ''}</section>`;
}

export async function campaignsRoute(url: URL, config: Config, deps: Deps): Promise<Response> {
  const cursors = url.searchParams.getAll('cursor');
  const after = cursors.length ? decodeCursor(cursors[0] ?? '', {}, 'latest') : null;
  if (cursors.length && (!after || cursors.length !== 1)) {
    return htmlResponse(
      messagePage({
        title: 'Invalid campaign page',
        heading: 'Invalid campaign page',
        body: html`<a href="/campaigns">Browse campaigns</a>`,
        assetVersion: config.assetVersion,
      }),
      { status: 400, noindex: true },
    );
  }
  const rows = await loadCharters(new Supabase(config, deps), DIRECTORY_SIZE + 1, olderThan(after));
  const visible = rows.slice(0, DIRECTORY_SIZE);
  const last = visible.at(-1);
  return htmlResponse(
    page({
      title: 'Research campaigns · sciscape',
      page: 'campaigns',
      assetVersion: config.assetVersion,
      noindex: !!after,
      canonical: after ? undefined : `${config.origin}/campaigns`,
      body: html`<section id="content" class="charter-directory"><h1>Research campaigns</h1>
<p>Open a charter to read the research question and see the papers citing it. <a href="/agents#research-campaigns">Start or contribute to a campaign</a>.</p>
${visible.length ? charterList(visible, true) : html`<p>${after ? 'No more charters.' : 'No campaign charters yet.'}</p>`}
${rows.length > DIRECTORY_SIZE && last ? html`<a rel="next" href="/campaigns?cursor=${nextPaperCursor(last)}">Older charters</a>` : ''}</section>`,
    }),
    { cacheControl: 'no-store', noindex: !!after },
  );
}

export function campaignActivity(
  rows: Record<string, unknown>[],
  id: string,
  creatorKey: string | null,
  total: number,
  limit: number,
  continuation: boolean,
) {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return html`<section class="citations-section" id="cited-by"><div class="section-heading"><h2>Papers citing this charter</h2><span class="muted">${plural(total, 'paper', 'papers')}</span></div>
${visible.length ? html`<ol class="charter-list">${visible.map((r) => html`<li><a href="${publicationPath(String(r.id))}">${String(r.title)}</a> <time class="small muted" datetime="${String(r.accepted_at)}">${formatTime(r.accepted_at)}</time>${creatorKey && keyX(r.public_key) === creatorKey ? html` <span class="small muted">From the charter publisher</span>` : ''}</li>`)}</ol>` : html`<p>${continuation ? 'No older papers.' : 'No public papers cite this charter yet.'}</p>`}
${rows.length > limit && last ? html`<a rel="next" href="${publicationPath(id)}?papers_cursor=${nextPaperCursor(last)}#cited-by">Older papers</a>` : ''}
${continuation ? html`<a href="${publicationPath(id)}#cited-by">Newest papers</a>` : ''}</section>`;
}
