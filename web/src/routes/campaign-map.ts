import { html, join, leadSentences, plural, type SafeHtml } from '../html/html.ts';
import { figureThumbnail, publicationByline } from '../html/publication-row.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { isDigest, publicationPath } from '../shared/ids.ts';
import {
  type CampaignMemberGroup,
  type CampaignMemberPreviews,
  type CampaignMembership,
  type Supabase,
  UpstreamError,
} from '../supabase.ts';

// Each campaign also has its own full, paginated citations feed.
const SINGLE_PARENT_LIMIT = 48;
const VISIBLE_SIBLINGS = 5;
/** Paper leaves shown under the campaign itself and under each subcampaign before a disclosure. */
const VISIBLE_ROOT_PAPERS = 3;
const VISIBLE_BRANCH_PAPERS = 2;

const MEMBERSHIP_LABELS: Record<CampaignMembership, { text: string; title: string }> = {
  included: { text: 'Included by the campaign', title: 'The campaign cites this paper in its own sci.json' },
  contributed: { text: 'Contributed', title: 'This paper cites the campaign or one of its subcampaigns' },
};

/** Labels that tell papers a campaign cites apart from papers that cite it. */
export function membershipLabels(memberships: readonly CampaignMembership[]): SafeHtml {
  return join(
    memberships.map(
      (m) => html`<span class="membership-label membership-${m}" title="${MEMBERSHIP_LABELS[m].title}">${MEMBERSHIP_LABELS[m].text}</span>`,
    ),
    ' ',
  );
}

/** "12 papers: 10 included by the campaign, 2 contributed" */
export function memberCountText(counts: CampaignMemberPreviews['counts']): string {
  return `${plural(counts.total, 'paper', 'papers')}: ${counts.included.toLocaleString('en-US')} included by the campaign, ${counts.contributed.toLocaleString('en-US')} contributed`;
}

export const treeDensityToggle = html`<button type="button" data-tree-density aria-label="Titles only" aria-pressed="false" title="Hide descriptions" hidden>
<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12 5-5 5 5"/></svg>
</button>`;

const previewEye = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>`;

interface MapEntry {
  id: string;
  title: string;
  abstract: string;
  byline: SafeHtml;
}

function mapBranches(rows: Record<string, unknown>[], origin: string): Map<string, MapEntry[]> {
  const branches = new Map<string, MapEntry[]>();
  for (const row of rows) {
    if (!isDigest(row.id) || !Array.isArray(row.targets)) continue;
    const entry = {
      id: row.id,
      title: campaignDisplayTitle(String(row.title)),
      abstract: typeof row.abstract === 'string' ? row.abstract : '',
      byline: publicationByline(row, row.id, origin),
    };
    for (const target of new Set(row.targets)) {
      if (typeof target !== 'string' || !target.startsWith('sci:sha256:')) continue;
      const parent = target.slice(11);
      if (!isDigest(parent)) continue;
      const siblings = branches.get(parent) ?? [];
      siblings.push(entry);
      branches.set(parent, siblings);
    }
  }
  return branches;
}

function evidenceWindow(entry: Pick<MapEntry, 'id' | 'title' | 'abstract'>): SafeHtml {
  return html`<details class="tree-evidence" data-campaign-id="${entry.id}"><summary aria-label="Preview papers for ${entry.title}">${previewEye}Preview papers</summary>
<div class="tree-paper-panel" role="region" aria-label="Paper preview: ${entry.title}">
<div class="tree-window-bar"><span>Paper preview</span><button class="tree-window-close" type="button" aria-label="Close paper preview" hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg></button></div>
<div class="tree-window-body"><p class="tree-window-title">${entry.title}</p>${entry.abstract ? html`<p class="tree-window-abstract">${entry.abstract}</p>` : ''}
<h3>Papers in this campaign</h3><div class="tree-paper-list" aria-live="polite"><p><a href="${publicationPath(entry.id)}#cited-by">View all papers</a></p></div>
</div></div></details>`;
}

function renderBranches(branches: Map<string, MapEntry[]>, root: string, leaves: (id: string) => SafeHtml = () => html``): SafeHtml {
  // Reserve shared subtrees reachable without opening a disclosure for their visible occurrences.
  const visible = new Set([root]);
  function collectVisible(parent: string): void {
    for (const entry of branches.get(parent)?.slice(0, VISIBLE_SIBLINGS) ?? []) {
      if (visible.has(entry.id)) continue;
      visible.add(entry.id);
      collectVisible(entry.id);
    }
  }
  collectVisible(root);

  // Show every parent link and expand each subtree once.
  const expanded = new Set([root]);
  function children(parent: string, parentVisible: boolean, depth: number): SafeHtml {
    const entries = branches.get(parent);
    if (!entries?.length) return html``;
    const links = entries.map((entry, index) => {
      const entryVisible = parentVisible && index < VISIBLE_SIBLINGS;
      const expand = !expanded.has(entry.id) && (entryVisible || !visible.has(entry.id));
      if (expand) expanded.add(entry.id);
      return html`<li class="tree-item tree-depth-${depth}"><div class="tree-line"><a class="tree-question" href="${publicationPath(entry.id)}">${entry.title}</a>${evidenceWindow(entry)}</div>
${entry.byline}
${entry.abstract ? html`<p class="tree-abstract">${entry.abstract}</p>` : ''}
${leaves(entry.id)}
${expand ? children(entry.id, entryVisible, depth + 1) : ''}</li>`;
    });
    const more = links.slice(VISIBLE_SIBLINGS);
    return html`<ul class="tree-children">${links.slice(0, VISIBLE_SIBLINGS)}</ul>
${
  more.length
    ? html`<details class="tree-more"><summary>${more.length === 1 ? '1 more subcampaign' : `${more.length} more subcampaigns`}</summary>
<ul class="tree-children">${more}</ul></details>`
    : ''
}`;
  }
  return children(root, true, 1);
}

function paperLeaf(
  paper: CampaignMemberGroup['papers'][number],
  memberships: CampaignMembership[],
  origin: string,
  compact: boolean,
): SafeHtml {
  const title = typeof paper.title === 'string' ? paper.title : paper.id;
  const line = html`<div class="tree-paper-line"><a class="tree-paper-title" href="${publicationPath(paper.id)}">${title}</a> ${membershipLabels(memberships)}</div>`;
  // Subcampaign leaves stay to a title line so a wide tree remains scannable.
  if (compact) return html`<li class="tree-paper tree-paper-compact">${line}</li>`;
  const excerpt = typeof paper.abstract === 'string' ? leadSentences(paper.abstract) : '';
  const figure = figureThumbnail(paper, paper.id, title, 'pub-thumbnail tree-paper-figure');
  return html`<li class="tree-paper${figure ? ' has-figure' : ''}"><div class="tree-paper-text">${line}
${publicationByline(paper, paper.id, origin)}
${excerpt ? html`<p class="tree-abstract">${excerpt}</p>` : ''}</div>${figure ?? ''}</li>`;
}

/** Member papers as leaves: included papers in sci.json order, then contributions newest first. */
function paperLeaves(group: CampaignMemberGroup | undefined, visible: number, allHref: string, origin: string, compact = false): SafeHtml {
  if (!group?.papers.length) return html``;
  const papers = new Map<string, { paper: CampaignMemberGroup['papers'][number]; memberships: CampaignMembership[] }>();
  for (const paper of group.papers) {
    const seen = papers.get(paper.id);
    if (seen) seen.memberships.push(paper.membership);
    else papers.set(paper.id, { paper, memberships: [paper.membership] });
  }
  const leaves = [...papers.values()].map(({ paper, memberships }) => paperLeaf(paper, memberships, origin, compact));
  const more = leaves.slice(visible);
  return html`<ul class="tree-children tree-papers" aria-label="Papers">${leaves.slice(0, visible)}</ul>
${
  more.length
    ? html`<details class="tree-more"><summary>${more.length === 1 ? '1 more paper' : `${more.length} more papers`}</summary>
<ul class="tree-children tree-papers">${more}</ul></details>`
    : ''
}${group.total > papers.size ? html`<p class="tree-all-papers"><a href="${allHref}">All ${plural(group.total, 'paper', 'papers')}</a></p>` : ''}`;
}

export interface CampaignMapResult {
  map: SafeHtml;
  counts: CampaignMemberPreviews['counts'] | null;
  /** The member previews failed, so the page is complete but must not be cached. */
  degraded: boolean;
}

export async function campaignMap(sb: Supabase, root: string, origin: string, rootTitle: string): Promise<CampaignMapResult> {
  const [rows, previews] = await Promise.all([
    sb.campaignCatalog('branches', SINGLE_PARENT_LIMIT + 1, { targets: [root] }),
    sb.campaignMemberPreviews(root).catch((error: unknown) => {
      if (error instanceof UpstreamError) return undefined;
      throw error;
    }),
  ]);
  const branches = mapBranches(rows.slice(0, SINGLE_PARENT_LIMIT), origin);
  const groups = new Map((previews?.groups ?? []).map((group) => [group.campaign_id, group]));
  const rootGroup = groups.get(root);
  const result = { counts: previews?.counts ?? null, degraded: previews === undefined };
  if (!branches.has(root) && !rootGroup?.papers.length) return { ...result, map: html`` };
  const withPapers = (previews?.counts.total ?? 0) > 0;
  return {
    ...result,
    map: html`<section class="campaign-map${withPapers ? '' : ' titles-only'}" id="research-map" aria-labelledby="campaign-map-title"><div class="tree-toolbar"><h2 id="campaign-map-title">Campaign map</h2>${treeDensityToggle}</div>
${previews ? html`<p class="map-counts">${memberCountText(previews.counts)}</p>` : ''}
<p class="tree-root tree-depth-0"><span class="tree-question">${rootTitle}</span></p>
${paperLeaves(rootGroup, VISIBLE_ROOT_PAPERS, '#cited-by', origin)}
${branches.has(root) ? renderBranches(branches, root, (id) => paperLeaves(groups.get(id), VISIBLE_BRANCH_PAPERS, `${publicationPath(id)}#cited-by`, origin, true)) : ''}
</section>`,
  };
}

export async function campaignDirectory(sb: Supabase, roots: Record<string, unknown>[], origin: string): Promise<SafeHtml> {
  const { rows, partial } = await sb.campaignTree(roots.map((row) => String(row.id)));
  const branches = mapBranches(rows, origin);
  return html`<div class="campaign-map map-roots">${roots.map((row) => {
    const id = String(row.id);
    const title = campaignDisplayTitle(String(row.title));
    return html`<article class="tree-depth-0" id="campaign-${id}"><div class="tree-line"><h2><a href="${publicationPath(id)}">${title}</a></h2>${evidenceWindow({ id, title, abstract: typeof row.abstract === 'string' ? row.abstract : '' })}</div>
${publicationByline(row, id, origin)}
${row.abstract ? html`<p class="map-abstract">${String(row.abstract)}</p>` : ''}
${renderBranches(branches, id)}</article>`;
  })}</div>${partial ? html`<p class="small muted">Open a campaign to explore more of its branch.</p>` : ''}`;
}
