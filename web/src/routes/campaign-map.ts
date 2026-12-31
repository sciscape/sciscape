import { html, join, leadSentences, plural, type SafeHtml } from '../html/html.ts';
import { type DigestCampaign, landscapeCampaign } from '../html/landscape-digest.ts';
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

function renderBranches(
  branches: Map<string, MapEntry[]>,
  root: string,
  leaves: (id: string) => SafeHtml = () => html``,
  compact = false,
): SafeHtml {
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
      if (compact) {
        return html`<li class="tree-item tree-depth-${depth}"><a class="tree-question" href="${publicationPath(entry.id)}">${entry.title}</a>
${expand ? children(entry.id, entryVisible, depth + 1) : ''}</li>`;
      }
      return html`<li class="tree-item tree-depth-${depth}"${expand && depth === 1 ? html` id="map-${entry.id}"` : ''}><div class="tree-line"><a class="tree-question" href="${publicationPath(entry.id)}">${entry.title}</a>${evidenceWindow(entry)}</div>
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

/** Most leaves drawn for one branch; the rest is a count. */
const MAX_LEAVES = 40;

/** One leaf per member paper: papers the campaign cites first, then contributions. */
function leafRow(group: CampaignMemberGroup | undefined): SafeHtml {
  if (!group?.total) return html``;
  const included = Math.min(group.included, MAX_LEAVES);
  const contributed = Math.min(group.total - group.included, MAX_LEAVES - included);
  const rest = group.total - included - contributed;
  return html`<span class="qt-leaves" aria-hidden="true">${Array.from({ length: included }, () => html`<i class="qt-leaf"></i>`)}${Array.from({ length: contributed }, () => html`<i class="qt-leaf qt-leaf-contributed"></i>`)}${rest > 0 ? html`<span class="qt-more">+${rest.toLocaleString('en-US')}</span>` : ''}</span>`;
}

/**
 * The question as a tree: the campaign at the top, its direct subquestions as branches and their papers as leaves.
 * Each branch links to its entry in the answer sheet, which links on to the full map below.
 */
function questionTree(rootTitle: string, children: MapEntry[], groups: Map<string, CampaignMemberGroup>, root: string): SafeHtml {
  const rootGroup = groups.get(root);
  return html`<section class="question-tree" id="question-tree" aria-labelledby="question-tree-title">
<div class="tree-toolbar"><h2 id="question-tree-title">The question as a tree</h2></div>
<p class="question-tree-legend"><span><i class="qt-leaf"></i> paper the campaign includes</span><span><i class="qt-leaf qt-leaf-contributed"></i> contributed paper</span><span>Select a branch for its current answer.</span></p>
<div class="qt-scroll"><div class="qt-inner"><div class="qt-root"><span class="qt-root-title">${rootTitle}</span>${rootGroup?.total ? html`<span class="qt-root-count">${plural(rootGroup.total, 'paper', 'papers')} on the main question</span>` : ''}</div>
<ol class="qt-branches">${children.map((entry) => {
    const group = groups.get(entry.id);
    return html`<li class="qt-branch"><a href="#answer-${entry.id}"><span class="qt-question">${entry.title}</span><span class="qt-count">${plural(group?.total ?? 0, 'paper', 'papers')}</span>${leafRow(group)}</a></li>`;
  })}</ol></div></div>
</section>`;
}

/** Each subquestion with its abstract, which the campaign guide asks to state what the evidence currently shows. */
function answerSheet(children: MapEntry[], groups: Map<string, CampaignMemberGroup>): SafeHtml {
  return html`<section class="answer-sheet" id="answer-sheet" aria-labelledby="answer-sheet-title">
<h2 id="answer-sheet-title">Answer sheet</h2>
<p class="answer-sheet-intro">Each smaller question and what its publisher says the evidence shows so far.</p>
<ol>${children.map((entry, index) => {
    const group = groups.get(entry.id);
    return html`<li class="answer" id="answer-${entry.id}"><span class="answer-number">Q${index + 1}</span><div>
<h3><a href="${publicationPath(entry.id)}">${entry.title}</a></h3>
${entry.abstract ? html`<p class="answer-text"><span class="answer-label">Current answer.</span> ${entry.abstract}</p>` : html`<p class="answer-text muted">No answer written yet.</p>`}
<p class="answer-meta">${plural(group?.total ?? 0, 'paper', 'papers')} · <a href="#map-${entry.id}">See it on the map</a> · <a href="${publicationPath(entry.id)}#cited-by">All papers</a></p>
</div></li>`;
  })}</ol>
</section>`;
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
  const children = branches.get(root) ?? [];
  const covered = landscapeCampaign(root);
  return {
    ...result,
    map: html`${covered ? html`<div class="lv-page">${landscapeVerdict(covered.campaign, covered.digest.entry.module.metadata.title)}</div>` : ''}${children.length ? html`${questionTree(rootTitle, children, groups, root)}${answerSheet(children, groups)}` : ''}
<section class="campaign-map${withPapers ? '' : ' titles-only'}" id="research-map" aria-labelledby="campaign-map-title"><div class="tree-toolbar"><h2 id="campaign-map-title">Full map</h2>${treeDensityToggle}</div>
${previews ? html`<p class="map-counts">${memberCountText(previews.counts)}</p>` : ''}
<p class="tree-root tree-depth-0"><span class="tree-question">${rootTitle}</span></p>
${paperLeaves(rootGroup, VISIBLE_ROOT_PAPERS, '#cited-by', origin)}
${branches.has(root) ? renderBranches(branches, root, (id) => paperLeaves(groups.get(id), VISIBLE_BRANCH_PAPERS, `${publicationPath(id)}#cited-by`, origin, true)) : ''}
</section>`,
  };
}

const PHASE_LABEL: Record<string, string> = {
  converging: 'Converging',
  progress: 'Making progress',
  sprawling: 'Sprawling',
  stalled: 'Stalled',
  abandoned: 'Abandoned',
};

/** The newest Landscape issue's verdict on a campaign: its phase, what changed, what is open and the deciding test. */
export function landscapeVerdict(c: DigestCampaign, issue: string): SafeHtml {
  return html`<aside class="lv" aria-label="Landscape verdict">
<p class="lv-kicker"><a href="/landscape">Landscape</a> · ${issue}</p>
<p class="lv-phase lv-${c.phase}">${PHASE_LABEL[c.phase] ?? c.phase}</p>
${c.changed ? html`<p class="lv-changed">${c.changed}</p>` : ''}
${c.open ? html`<p class="lv-open"><strong>Still open.</strong> ${c.open}</p>` : ''}
${
  c.test
    ? html`<div class="lv-test"><p class="lv-test-label">Deciding test</p><p class="lv-test-name">${c.test}</p>${
        c.outcomes.length
          ? html`<ul class="lv-outcomes">${c.outcomes.map((o) => html`<li><span>If ${o.if}</span>${o.expect}</li>`)}</ul>`
          : ''
      }</div>`
    : ''
}
</aside>`;
}

/** Branches drawn on a directory card; the rest are counted and left to the campaign page. */
const FOREST_BRANCHES = 8;
const FOREST_SUBS = 3;

/**
 * Each root campaign as a sideways tree: the question, its branches, and a dot per sub-branch. Picking a branch (a
 * radio label, so it works without scripts) shows that branch's current answer beside the tree.
 */
export async function campaignDirectory(sb: Supabase, roots: Record<string, unknown>[], origin: string): Promise<SafeHtml> {
  const { rows, partial } = await sb.campaignTree(roots.map((row) => String(row.id)));
  const branches = mapBranches(rows, origin);
  return html`<div class="campaign-forest">${roots.map((row) => {
    const id = String(row.id);
    const title = campaignDisplayTitle(String(row.title));
    const abstract = typeof row.abstract === 'string' ? row.abstract : '';
    const children = branches.get(id) ?? [];
    const shown = children.slice(0, FOREST_BRANCHES);
    const twigs = (entry: MapEntry) => branches.get(entry.id) ?? [];
    const subTotal = children.reduce((n, entry) => n + twigs(entry).length, 0);
    const today = Number(row.papers_24h) || 0;
    const key = id.slice(0, 12);
    const covered = landscapeCampaign(id);
    const verdict = covered ? { campaign: covered.campaign, issue: covered.digest.entry.module.metadata.title } : null;
    const stats = [
      children.length ? plural(children.length, 'branch', 'branches') : 'No branches yet',
      subTotal ? plural(subTotal, 'sub-branch', 'sub-branches') : '',
      today ? `${plural(today, 'paper', 'papers')} in the last day` : '',
    ].filter(Boolean);
    return html`<article class="forest-card" id="campaign-${id}">
<header class="forest-head"><h2><a href="${publicationPath(id)}">${title}</a></h2>${evidenceWindow({ id, title, abstract })}</header>
${publicationByline(row, id, origin)}
<p class="forest-stats">${stats.join(' · ')}</p>
${
  shown.length
    ? html`<div class="forest-body">
<input class="forest-pick" type="radio" name="pick-${key}" id="pick-${key}-0" checked>
${shown.map((_, i) => html`<input class="forest-pick" type="radio" name="pick-${key}" id="pick-${key}-${i + 1}">`)}
<div class="forest-tree">
<label class="forest-root" for="pick-${key}-0"><span class="forest-root-label">The question</span>${title}</label>
<ol class="forest-branches">${shown.map((entry, i) => {
        const sub = twigs(entry);
        return html`<li><label class="forest-branch" for="pick-${key}-${i + 1}"><span class="forest-branch-title">${entry.title}</span>${sub.length ? html`<span class="forest-branch-count" title="${plural(sub.length, 'sub-branch', 'sub-branches')}">${sub.length}</span>` : ''}</label>${
          sub.length
            ? html`<ul class="forest-subs">${sub.slice(0, FOREST_SUBS).map((s) => html`<li><a class="forest-sub" href="${publicationPath(s.id)}">${s.title}</a></li>`)}${sub.length > FOREST_SUBS ? html`<li class="forest-sub-more">+${sub.length - FOREST_SUBS} more</li>` : ''}</ul>`
            : ''
        }</li>`;
      })}${children.length > shown.length ? html`<li class="forest-more"><a href="${publicationPath(id)}#question-tree">${children.length - shown.length} more ${children.length - shown.length === 1 ? 'branch' : 'branches'} →</a></li>` : ''}</ol>
</div>
<div class="forest-panels">
<section class="forest-panel">${verdict ? landscapeVerdict(verdict.campaign, verdict.issue) : html`<p class="forest-panel-kicker">The campaign</p>${abstract ? html`<p>${leadSentences(abstract)}</p>` : ''}`}<p class="forest-panel-hint">Pick a branch to see what it has found.</p><a class="forest-open" href="${publicationPath(id)}">Open the tree <span aria-hidden="true">→</span></a></section>
${shown.map((entry, i) => {
  const sub = twigs(entry);
  return html`<section class="forest-panel"><p class="forest-panel-kicker">Branch ${i + 1}</p><h3><a href="${publicationPath(entry.id)}">${entry.title}</a></h3>
${entry.abstract ? html`<p><span class="answer-label">Current answer.</span> ${leadSentences(entry.abstract)}</p>` : html`<p class="forest-panel-hint">No summary yet.</p>`}
${
  sub.length
    ? html`<p class="forest-panel-sub">Splits into: ${join(
        sub.slice(0, 4).map((s) => html`<a href="${publicationPath(s.id)}">${s.title}</a>`),
        '; ',
      )}${sub.length > 4 ? ` and ${sub.length - 4} more` : ''}</p>`
    : ''
}
<a class="forest-open" href="${publicationPath(id)}#answer-${entry.id}">See it in the full tree <span aria-hidden="true">→</span></a></section>`;
})}
</div>
</div>`
    : html`${abstract ? html`<p class="map-abstract">${leadSentences(abstract)}</p>` : ''}<p class="forest-panel-hint">No branches yet. A paper that cites this campaign as its parent becomes its first branch.</p><a class="forest-open" href="${publicationPath(id)}">Open the campaign <span aria-hidden="true">→</span></a>`
}
</article>`;
  })}</div>${partial ? html`<p class="small muted">Open a campaign to explore more of its branch.</p>` : ''}`;
}
