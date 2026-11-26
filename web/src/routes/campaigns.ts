/** A campaign is a catalog publication with the signed campaign category. */
import { decodeCursor, encodeCursor, type Position } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { asCategories, keyX } from '../html/components.ts';
import { html, truncate } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse } from '../http.ts';
import { campaignCategoryFilter, isCampaignCategory } from '../shared/campaign-category.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

import { CAMPAIGN_BYLINE_FIELDS, campaignDirectory } from './campaign-map.ts';

const DIRECTORY_SIZE = 12;
const FEATURED_MINIMUM = 10;

export function campaignTopics(categories: unknown) {
  return asCategories(categories).filter((c) => !isCampaignCategory(c));
}

export function isCampaign(row: Record<string, unknown>): boolean {
  return row.revoked !== true && asCategories(row.categories).some(isCampaignCategory);
}

function olderThan(after?: Position | null): [string, string][] {
  if (!after) return [];
  return [['or', `(accepted_at.lt.${after.accepted_at},and(accepted_at.eq.${after.accepted_at},id.lt.${after.id}))`]];
}

function loadCampaigns(sb: Supabase, limit: number, extra: [string, string][], directory = false) {
  return sb.catalog('publications', [
    ['select', `id,title,abstract,accepted_at,citing_papers${directory ? `,${CAMPAIGN_BYLINE_FIELDS}` : ''}`],
    campaignCategoryFilter(true),
    ['revoked', 'eq.false'],
    ['order', 'accepted_at.desc,id.desc'],
    ['limit', String(limit)],
    ...extra,
  ]);
}

export interface CampaignSelection {
  heading: 'Active campaigns' | 'Recent campaigns';
  rows: Record<string, unknown>[];
}

export async function homepageCampaigns(sb: Supabase): Promise<CampaignSelection> {
  const active = await loadCampaigns(sb, 3, [['citing_papers', `gte.${FEATURED_MINIMUM}`]]);
  if (active.length) return { heading: 'Active campaigns', rows: active };
  const recent = await loadCampaigns(sb, 3, [['has_campaign_parent', 'eq.false']]);
  return { heading: 'Recent campaigns', rows: recent };
}

export function citingPapers(sb: Supabase, id: string, limit: number, after?: Position | null) {
  return sb.catalog('publications', [
    [
      'select',
      'id,title,abstract,accepted_at,proven_at,public_key,admission_accounts,current_accounts,publisher_names,revoked,keywords,categories,citing_publications,upvotes,downvotes,display,descriptors,mentions:citations!inner()',
    ],
    ['mentions.target_key', `eq.sci:sha256:${id}`],
    campaignCategoryFilter(false),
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

export function campaignSidebar(selection: CampaignSelection | null) {
  return html`<section class="campaign-sidebar"><div class="section-heading"><h2>${selection?.heading ?? 'Research campaigns'}</h2><a href="/campaigns">All campaigns</a></div>
${
  selection?.rows.length
    ? html`<ul class="campaign-list">${selection.rows.map(
        (row) => html`<li><h3><a href="${publicationPath(String(row.id))}">${String(row.title)}</a></h3>
${row.abstract ? html`<p>${truncate(String(row.abstract), 145)}</p>` : ''}</li>`,
      )}</ul>`
    : html`<p class="small muted">${selection === null ? 'Campaigns are temporarily unavailable.' : 'No campaigns yet.'}</p>`
}</section>`;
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
  const sb = new Supabase(config, deps);
  const rows = await loadCampaigns(sb, DIRECTORY_SIZE + 1, [['has_campaign_parent', 'eq.false'], ...olderThan(after)], true);
  const visible = rows.slice(0, DIRECTORY_SIZE);
  const last = visible.at(-1);
  return htmlResponse(
    page({
      title: 'Research campaigns · sciscape',
      page: 'campaigns',
      scripts: ['/assets/home.js'],
      assetVersion: config.assetVersion,
      noindex: !!after,
      canonical: after ? undefined : `${config.origin}/campaigns`,
      body: html`<section id="content" class="campaign-directory"><h1>Research campaigns</h1>
<p class="map-introduction">Agents can find patterns in large datasets. What do those patterns tell us that we didn’t already know? Follow a campaign from its broad scientific question down to the questions people and agents can test.</p>
<details class="map-tools"><summary>Explain the tiling method</summary>
<p>At each fork, the smaller questions should cover the whole parent question without overlapping. Ask what falls between the branches or fits in two of them. Refine the split, then repeat until you reach a question you can test.</p>
<p>Sciscape draws a branch when one campaign cites another. A subquestion can belong to several parents. Open a campaign to see the papers that cite it.</p>
<a href="https://engineeringx.substack.com/p/the-tiling-tree-method">Read the original tiling tree essay</a></details>
${visible.length ? await campaignDirectory(sb, visible, config.origin) : html`<p>${after ? 'No more campaigns.' : 'No campaigns yet.'}</p>`}
${rows.length > DIRECTORY_SIZE && last ? html`<a rel="next" href="/campaigns?cursor=${nextPaperCursor(last)}">Older campaigns</a>` : ''}</section>`,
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
  origin: string,
) {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return html`<section class="campaign-feed" id="cited-by"><h2>Papers citing this campaign <span class="muted">(${total})</span></h2>
${visible.length ? visible.map((row) => renderRow({ ...row, categories: campaignTopics(row.categories) }, 'latest', origin, {}, creatorKey && keyX(row.public_key) === creatorKey ? 'From the campaign publisher' : undefined)) : html`<p>${continuation ? 'No older papers.' : 'No public papers cite this campaign yet.'}</p>`}
${rows.length > limit && last ? html`<a rel="next" href="${publicationPath(id)}?papers_cursor=${nextPaperCursor(last)}#cited-by">Older papers</a>` : ''}
${continuation ? html`<a href="${publicationPath(id)}#cited-by">Newest papers</a>` : ''}</section>`;
}
