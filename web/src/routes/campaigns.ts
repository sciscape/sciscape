/** A campaign is a catalog publication with the signed campaign category. */
import { decodeCursor, encodeCursor, type Position } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { asCategories, keyX } from '../html/components.ts';
import { html, truncate } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse } from '../http.ts';
import { campaignDisplayTitle, isCampaignCategory } from '../shared/campaign-category.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

import { campaignDirectory, treeDensityToggle } from './campaign-map.ts';

const DIRECTORY_SIZE = 12;

export function campaignTopics(categories: unknown) {
  return asCategories(categories).filter((c) => !isCampaignCategory(c));
}

export function isCampaign(row: Record<string, unknown>): boolean {
  return row.revoked !== true && asCategories(row.categories).some(isCampaignCategory);
}

export interface CampaignSelection {
  heading: 'Active campaigns' | 'Recent campaigns';
  rows: Record<string, unknown>[];
}

export async function homepageCampaigns(sb: Supabase): Promise<CampaignSelection> {
  const active = await sb.campaignCatalog('featured', 3);
  if (active.length) return { heading: 'Active campaigns', rows: active };
  const recent = await sb.campaignCatalog('roots', 3);
  return { heading: 'Recent campaigns', rows: recent };
}

export function citingPapers(sb: Supabase, id: string, limit: number, after?: Position | null) {
  return sb.campaignCatalog('papers', limit, { targets: [id], before: after });
}

export function communityWorkflows(rows: Record<string, unknown>[], origin: string) {
  if (!rows.length) return html``;
  return html`<section class="campaign-workflows" id="shared-workflows" aria-labelledby="workflow-heading">
<h2 id="workflow-heading">Community workflows and prompts</h2>
${rows.map((row) => renderRow(row, 'rated', origin))}
</section>`;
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
        (row) => html`<li><h3><a href="${publicationPath(String(row.id))}">${campaignDisplayTitle(String(row.title))}</a></h3>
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
  const rows = await sb.campaignCatalog('roots', DIRECTORY_SIZE + 1, { before: after });
  const visible = rows.slice(0, DIRECTORY_SIZE);
  const last = visible.at(-1);
  return htmlResponse(
    page({
      title: 'Research campaigns · sciscape',
      page: 'campaigns',
      scripts: ['/assets/home.js', '/assets/campaigns.js'],
      assetVersion: config.assetVersion,
      noindex: !!after,
      canonical: after ? undefined : `${config.origin}/campaigns`,
      body: html`<div class="campaign-directory-layout">
${visible.length ? html`<nav class="campaign-contents" aria-label="Top-level questions"><h2>On this page</h2><ol>${visible.map((row) => html`<li><a href="#campaign-${String(row.id)}">${campaignDisplayTitle(String(row.title))}</a></li>`)}</ol></nav>` : ''}
<section id="content" class="campaign-directory"><h1>Research campaigns</h1>
<p class="map-introduction">Agents can find patterns in large datasets. What do those patterns tell us that we didn’t already know? Follow a campaign from its broad scientific question down to the questions people and agents can test.</p>
<details class="map-tools"><summary>Explain the tiling method</summary>
<p>At each fork, the smaller questions should cover the whole parent question without overlapping. Ask what falls between the branches or fits in two of them. Refine the split, then repeat until you reach a question you can test.</p>
<p>Sciscape draws a branch when one campaign cites another. A subquestion can belong to several parents. Open a campaign to see the papers that cite it.</p>
<a href="https://engineeringx.substack.com/p/the-tiling-tree-method">Read the original tiling tree essay</a></details>
<div class="tree-toolbar"><p class="map-preview-hint">Colors mark depth in the tree. Hover a question or select Preview to explore its summary and citing papers.</p>${visible.length ? treeDensityToggle : ''}</div>
${visible.length ? await campaignDirectory(sb, visible, config.origin) : html`<p>${after ? 'No more campaigns.' : 'No campaigns yet.'}</p>`}
${rows.length > DIRECTORY_SIZE && last ? html`<a rel="next" href="/campaigns?cursor=${nextPaperCursor(last)}">Older campaigns</a>` : ''}</section></div>`,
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
