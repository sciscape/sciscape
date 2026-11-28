/** A campaign is a catalog publication with the signed campaign category. */
import { decodeCursor, encodeCursor, type Position } from '../cursor.ts';
import type { Config, Deps } from '../env.ts';
import { asCategories, keyX } from '../html/components.ts';
import { html, truncate } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse, jsonError, jsonResponse, methodNotAllowed, optionsResponse } from '../http.ts';
import { campaignDisplayTitle, isCampaignCategory } from '../shared/campaign-category.ts';
import { CAMPAIGN_FIELDS, type CampaignField, campaignSearchPath, isCampaignField, parseCampaignScope } from '../shared/campaign-scope.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';

import { campaignDirectory, treeDensityToggle } from './campaign-map.ts';

const DIRECTORY_SIZE = 12;
const fieldIcons = {
  brain:
    'M12 19a3 3 0 0 1-5.8 1A3.5 3.5 0 0 1 4 14a3 3 0 0 1 1.5-5.2A3.5 3.5 0 0 1 12 6a3.5 3.5 0 0 1 6.5 2.8A3 3 0 0 1 20 14a3.5 3.5 0 0 1-2.2 6A3 3 0 0 1 12 19Zm0 0V6m-4 4c0 2-1 3-3 3m11-3c0 2 1 3 3 3m-7 3c0-2 2-3 4-3m-8 0c2 0 4 1 4 3',
  pi: 'M4 8h16M9 8v6a6 6 0 0 1-2 5m8-11v8c0 2 1 3 3 3h1',
  orbit: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm-4 5C3 12 1 16 3 18s9-1 14-5c5-4 6-7 4-8-2-1-5 0-8 2',
  wave: 'M2 12h3c2 0 2-7 5-7s3 14 6 14 3-7 5-7h1',
} as const;

function fieldNavigation(active: CampaignField | null) {
  return html`<nav class="campaign-field-picker" aria-label="Campaign fields">
    ${(Object.keys(CAMPAIGN_FIELDS) as CampaignField[]).map((slug) => {
      const field = CAMPAIGN_FIELDS[slug];
      return html`<a href="/campaigns?field=${slug}" ${active === slug ? html`aria-current="page"` : ''}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${fieldIcons[field.icon]}"/></svg>
        <span>${field.title}</span></a>`;
    })}
  </nav>`;
}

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
  const fields = url.searchParams.getAll('field');
  const rawField = fields[0] ?? '';
  const field = isCampaignField(rawField) ? rawField : null;
  const filters = field ? { campaign: field } : {};
  const cursors = url.searchParams.getAll('cursor');
  const after = cursors.length ? decodeCursor(cursors[0] ?? '', filters, 'latest') : null;
  if ((fields.length && (!field || fields.length !== 1)) || (cursors.length && (!after || cursors.length !== 1))) {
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
  const rows = await sb.campaignCatalog(field ? 'field' : 'roots', DIRECTORY_SIZE + 1, { before: after, field: field ?? undefined });
  const fieldTitle = field ? CAMPAIGN_FIELDS[field].title : null;
  const directoryPath = field ? `/campaigns?field=${field}` : '/campaigns';
  const visible = rows.slice(0, DIRECTORY_SIZE);
  const last = visible.at(-1);
  return htmlResponse(
    page({
      title: `${fieldTitle ?? 'Research campaigns'} · sciscape`,
      page: 'campaigns',
      scripts: ['/assets/home.js', '/assets/campaigns.js'],
      assetVersion: config.assetVersion,
      noindex: !!after,
      canonical: after ? undefined : `${config.origin}${directoryPath}`,
      body: html`<div class="campaign-directory-layout">
${visible.length ? html`<nav class="campaign-contents" aria-label="Top-level questions"><h2>On this page</h2><ol>${visible.map((row) => html`<li><a href="#campaign-${String(row.id)}">${campaignDisplayTitle(String(row.title))}</a></li>`)}</ol></nav>` : ''}
<section id="content" class="campaign-directory"><h1>${fieldTitle ?? 'Research campaigns'}</h1>
${fieldNavigation(field)}
${
  field
    ? html`<div class="campaign-field-actions"><a href="/campaigns">All campaigns</a><a class="campaign-search-link" href="${campaignSearchPath(field)}">Search ${fieldTitle} papers</a></div>`
    : html`
<div class="map-introduction"><p>Browse a field or follow a campaign from its main question to the questions contributors can test.</p>
<details class="map-tools"><summary>Explain the tiling method</summary>
<p class="map-tools-body">At each fork, split a broad question into smaller questions that cover it without overlapping. Sciscape uses signed campaign citations and editorial placements. A subquestion can have several parents. <a href="https://engineeringx.substack.com/p/the-tiling-tree-method">Read the original tiling tree essay</a>.</p></details></div>`
}
${visible.length ? html`<div class="tree-toolbar"><p class="map-preview-hint">Select the eye icon to preview citing papers.</p>${treeDensityToggle}</div>` : ''}
${visible.length ? await campaignDirectory(sb, visible, config.origin) : html`<p>${after ? 'No more campaigns.' : field ? 'No research campaigns have been placed in this field yet.' : 'No campaigns yet.'}</p>`}
${rows.length > DIRECTORY_SIZE && last ? html`<a rel="next" href="${directoryPath}${field ? '&' : '?'}cursor=${encodeCursor(filters, 'latest', { accepted_at: String(last.accepted_at), id: String(last.id) })}">Older campaigns</a>` : ''}</section></div>`,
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

export async function campaignInfoRoute(request: Request, rawScope: string | null, config: () => Config, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  if (rawScope === null) {
    return jsonResponse(
      {
        fields: Object.entries(CAMPAIGN_FIELDS).map(([id, field]) => ({
          id,
          title: field.title,
          url: `/api/campaigns/${id}`,
        })),
      },
      200,
      'public, max-age=300',
    );
  }
  const scope = parseCampaignScope(rawScope);
  if (!scope) return jsonError(400, 'invalid_campaign', 'Use a field slug or full campaign digest.');
  const cursors = new URL(request.url).searchParams.getAll('after');
  const after = cursors[0];
  if (cursors.length > 1 || (after !== undefined && !DIGEST_RE.test(after))) {
    return jsonError(400, 'invalid_cursor', 'Use the next_child_cursor from the previous response.');
  }
  const info = await new Supabase(config(), deps).rpc('campaign_info', { p_scope: scope, ...(after ? { p_after: after } : {}) });
  return info ? jsonResponse(info, 200, 'no-store') : jsonError(404, 'campaign_not_found', 'Campaign not found.');
}
