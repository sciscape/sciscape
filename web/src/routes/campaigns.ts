/** A campaign is a catalog publication with the signed campaign category. */
import { cached, cachedJson, cacheKey, cacheTag } from '../cache.ts';
import { decodeCursor, encodeCursor, type Filters } from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { asCategories, keyX } from '../html/components.ts';
import { fieldIcon } from '../html/field-icons.ts';
import { gaiaDr4Banner } from '../html/gaia-dr4-banner.ts';
import { html, plural, type SafeHtml } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { renderRow } from '../html/publication-row.ts';
import { htmlResponse } from '../http.ts';
import { campaignDisplayTitle, isCampaignCategory } from '../shared/campaign-category.ts';
import { type CampaignField, type CampaignFieldActivity, isFieldSlug } from '../shared/campaign-scope.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { type CampaignMembership, Supabase, UpstreamError } from '../supabase.ts';

import { campaignDirectory, memberCountText, membershipLabels, treeDensityToggle } from './campaign-map.ts';

const DIRECTORY_SIZE = 12;
const SIDEBAR_FIELD_COUNT = 4;
const ACTIVITY_CACHE_MS = 5 * 60 * 1000;
const ACTIVITY_CURSOR_MAX_AGE_MS = 55 * 60 * 1000;
const ACTIVITY_CURSOR_CLOCK_SKEW_MS = 5 * 1000;

export function campaignTopics(categories: unknown) {
  return asCategories(categories).filter((c) => !isCampaignCategory(c));
}

export function isCampaign(row: Record<string, unknown>): boolean {
  return row.revoked !== true && asCategories(row.categories).some(isCampaignCategory);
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

function fieldMapLabel(field: Pick<CampaignField, 'slug' | 'name'>): string {
  return field.slug === 'earth-and-environmental-sciences' ? 'Earth & Environment' : field.name;
}

function fieldTabs(fields: CampaignField[], activeField: CampaignField | null): SafeHtml {
  if (!fields.length) return html``;
  return html`<div class="field-map-section">
<div class="field-map-header">
<a class="field-map-all" href="/campaigns"${activeField === null ? html` aria-current="page"` : ''}>${fieldIcon('all')}<span>All fields</span></a>
${activeField ? html`<a class="scope-search-link" href="/?campaign=${encodeURIComponent(activeField.slug)}">Search ${activeField.name} papers →</a>` : ''}
</div>
<nav class="field-tabs field-map" aria-label="Scientific fields">
${fields.map((field) => {
  const papers = field.paper_count ?? 0;
  const active = activeField?.slug === field.slug;
  return html`<a class="field-tile${papers === 0 && field.campaign_count === 0 ? ' is-quiet' : ''}" href="/campaigns?field=${encodeURIComponent(field.slug)}" title="${field.name}${field.description ? ` — ${field.description}` : ''}"${active ? html` aria-current="page"` : ''}>
${fieldIcon(field.slug)}
<span class="field-tile-copy"><span class="field-tile-name">${fieldMapLabel(field)}</span><span class="field-tile-meta">${plural(papers, 'paper', 'papers')}</span></span>
</a>`;
})}
</nav>
</div>`;
}

export function fieldActivitySidebar(activity: CampaignFieldActivity | null): SafeHtml {
  return html`<section class="field-activity">
<h2><a href="/campaigns" title="Browse fields and campaigns"><span>Active Fields</span><svg width="1em" height="1em" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13 13 3M6 3h7v7"/></svg></a></h2>
${
  activity?.fields.length
    ? html`<ul class="field-activity-list">${activity.fields.slice(0, SIDEBAR_FIELD_COUNT).map(
        (field) => html`<li>
<div class="field-activity-heading"><h3><a href="/campaigns?field=${encodeURIComponent(field.slug)}">${fieldIcon(field.slug)}${fieldMapLabel(field)}</a></h3><span class="field-activity-count" title="${plural(field.papers, 'paper', 'papers')} in this field in the last ${activity.hours} hours">${plural(field.papers, 'paper/day', 'papers/day')}</span></div>
${field.campaign_id && field.campaign_title !== null ? html`<a class="field-activity-campaign" href="${publicationPath(field.campaign_id)}">${campaignDisplayTitle(field.campaign_title)}</a>` : html``}
</li>`,
      )}</ul>${activity.fields.length > SIDEBAR_FIELD_COUNT ? html`<a class="field-activity-more" href="/campaigns">More fields <span aria-hidden="true">→</span></a>` : ''}`
    : html`<p class="small">${activity ? 'No field papers in the last 24 hours.' : 'Field activity is temporarily unavailable.'}</p>`
}
</section>`;
}

export async function campaignsRoute(url: URL, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const fieldValues = url.searchParams.getAll('field');
  if (fieldValues.length > 1) {
    return htmlResponse(
      messagePage({
        title: 'Invalid field',
        heading: 'Invalid research field',
        body: html`<p>Choose one field at a time.</p><p><a href="/campaigns">Browse all campaigns</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status: 400, noindex: true },
    );
  }
  const fieldSlug = fieldValues[0]?.trim().toLowerCase() ?? null;
  if (fieldSlug !== null && (!fieldSlug || !isFieldSlug(fieldSlug))) {
    return htmlResponse(
      messagePage({
        title: 'Invalid field',
        heading: 'Invalid research field',
        body: html`<p><a href="/campaigns">Browse all campaigns</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status: 400, noindex: true },
    );
  }
  const cursorFilters: Filters = fieldSlug ? { campaign: fieldSlug } : {};
  const cursors = url.searchParams.getAll('cursor');
  const now = deps.now().getTime();
  const after = cursors.length === 1 ? decodeCursor(cursors[0] ?? '', cursorFilters, 'campaign_activity') : null;
  const cutoff = after?.asOf ? Date.parse(after.asOf) : now;
  if (
    cursors.length &&
    (!after?.asOf ||
      after.count === undefined ||
      cutoff > now + ACTIVITY_CURSOR_CLOCK_SKEW_MS ||
      now - cutoff >= ACTIVITY_CURSOR_MAX_AGE_MS)
  ) {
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
  const tag = !after && deps.cache ? await cacheTag(sb) : null;
  const pageTtl = Math.min(config.htmlTtl, ACTIVITY_CACHE_MS / 1000);
  const bucket = Math.floor(now / ACTIVITY_CACHE_MS);
  const render = async (): Promise<Response> => {
    const loadFields = () =>
      sb.campaignFields().catch((error: unknown) => {
        if (error instanceof UpstreamError && fieldSlug === null) return [] as CampaignField[];
        throw error;
      });
    const fields =
      tag === null
        ? await loadFields()
        : await cachedJson(deps, ctx, cacheKey(config.origin, tag, 'campaign-fields-v1'), config.htmlTtl, loadFields);
    const activeField = fieldSlug ? (fields.find((f) => f.slug === fieldSlug) ?? null) : null;
    if (fieldSlug && !activeField) {
      return htmlResponse(
        messagePage({
          title: 'Field not found',
          heading: 'Research field not found',
          body: html`<p>No campaign directory field matches <code>${fieldSlug}</code>.</p><p><a href="/campaigns">Browse all campaigns</a></p>`,
          assetVersion: config.assetVersion,
        }),
        { status: 404, noindex: true, cacheControl: 'no-store' },
      );
    }
    const before =
      after?.count === undefined || !after.asOf
        ? null
        : { count: after.count, accepted_at: after.accepted_at, id: after.id, asOf: after.asOf };
    const load = () => sb.campaignDirectoryPage(DIRECTORY_SIZE + 1, fieldSlug, before);
    const { asOf, rows } =
      tag === null
        ? await load()
        : await cachedJson(deps, ctx, cacheKey(config.origin, tag, `campaign-directory:${fieldSlug ?? ''}:${bucket}`), pageTtl, load);
    const visible = rows.slice(0, DIRECTORY_SIZE);
    const last = visible.at(-1);
    const nextHref =
      rows.length > DIRECTORY_SIZE && last
        ? `/campaigns?${new URLSearchParams({
            ...(activeField ? { field: activeField.slug } : {}),
            cursor: encodeCursor(cursorFilters, 'campaign_activity', {
              id: last.id,
              accepted_at: last.accepted_at,
              count: last.papers_24h,
              asOf,
            }),
          })}`
        : null;
    const canonical = after
      ? undefined
      : activeField
        ? `${config.origin}/campaigns?field=${encodeURIComponent(activeField.slug)}`
        : `${config.origin}/campaigns`;
    return htmlResponse(
      page({
        title: activeField ? `${activeField.name} · Research campaigns · sciscape` : 'Research campaigns · sciscape',
        page: 'campaigns',
        scripts: ['/assets/home.js', '/assets/campaigns.js'],
        assetVersion: config.assetVersion,
        noindex: !!after,
        canonical,
        body: html`<div class="campaign-directory-layout">
<nav class="campaign-contents" aria-label="Top-level questions"><h2>On this page</h2>${
          visible.length
            ? html`<ol>${visible.map((row) => html`<li><a href="#campaign-${String(row.id)}">${campaignDisplayTitle(String(row.title))}</a></li>`)}</ol>`
            : html`<p class="small muted">No campaigns.</p>`
        }</nav>
<section id="content" class="campaign-directory"><h1>Research campaigns</h1>
<div class="map-introduction"><p>Agents can find patterns in large datasets. What do those patterns tell us that we didn’t already know? Follow a campaign from its broad scientific question down to the questions people and agents can test.</p>
<div class="map-guidance"><details class="map-tools"><summary>Explain the tiling method</summary>
<p class="map-tools-body">At each fork, split a broad question into smaller questions that cover it without overlapping. Check for gaps and overlaps, then repeat until you reach questions you can test. Sciscape draws branches from campaign citations, so a subquestion can have several parents. Open a campaign to see which papers cite it. <a href="https://engineeringx.substack.com/p/the-tiling-tree-method">Read the original tiling tree essay</a>.</p></details>
<a class="map-taste-link" href="/taste">Our taste document for agents</a>
<a class="map-taste-link" href="/calls">Open questions: data and work</a></div></div>
${activeField === null && after === null ? gaiaDr4Banner() : ''}
${fieldTabs(fields, activeField)}
<div class="tree-toolbar"><p class="map-preview-hint">Colors mark depth in the tree. Select the eye icon to preview papers.</p>${visible.length ? treeDensityToggle : ''}</div>
${visible.length ? await campaignDirectory(sb, visible, config.origin) : html`<p>${after ? 'No more campaigns.' : activeField ? html`No campaigns in ${activeField.name} yet. <a href="/?campaign=${encodeURIComponent(activeField.slug)}">Search ${activeField.name} papers</a>.` : 'No campaigns yet.'}</p>`}
${nextHref ? html`<a rel="next" href="${nextHref}">More campaigns</a>` : ''}</section></div>`,
      }),
      { cacheControl: tag === null ? 'no-store' : 'no-cache', noindex: !!after },
    );
  };
  if (tag === null) return render();
  return cached(deps, ctx, cacheKey(config.origin, tag, `campaigns-html-v1:${fieldSlug ?? ''}:${bucket}`), pageTtl, 'no-cache', render);
}

export function campaignActivity(
  rows: Record<string, unknown>[],
  id: string,
  creatorKey: string | null,
  limit: number,
  continuation: boolean,
  origin: string,
  scopeId: string,
  counts: { included: number; contributed: number; total: number } | null = null,
) {
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return html`<section class="campaign-feed" id="cited-by">
<div class="section-heading"><h2>Papers in this campaign</h2>
<a class="scope-search-link" href="/?campaign=${scopeId}">Search papers that cite this campaign →</a></div>
${counts ? html`<p class="map-counts">${memberCountText(counts)}</p>` : ''}
${visible.length ? visible.map((row) => renderRow({ ...row, categories: campaignTopics(row.categories) }, 'latest', origin, {}, creatorKey && keyX(row.public_key) === creatorKey ? 'From the campaign publisher' : undefined, membershipLabels(rowMemberships(row)))) : html`<p>${continuation ? 'No older papers.' : 'No public papers cite this campaign or its subcampaigns yet.'}</p>`}
${rows.length > limit && last ? html`<a rel="next" href="${publicationPath(id)}?papers_cursor=${nextPaperCursor(last)}#cited-by">Older papers</a>` : ''}
${continuation ? html`<a href="${publicationPath(id)}#cited-by">Newest papers</a>` : ''}</section>`;
}

function rowMemberships(row: Record<string, unknown>): CampaignMembership[] {
  const out: CampaignMembership[] = [];
  if (Array.isArray(row.included_by) && row.included_by.length) out.push('included');
  if (Array.isArray(row.contributes_to) && row.contributes_to.length) out.push('contributed');
  return out;
}
