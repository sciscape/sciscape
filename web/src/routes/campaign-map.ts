import { html, type SafeHtml } from '../html/html.ts';
import { publicationByline } from '../html/publication-row.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { isDigest, publicationPath } from '../shared/ids.ts';
import type { Supabase } from '../supabase.ts';

// Each campaign also has its own full, paginated citations feed.
const SINGLE_PARENT_LIMIT = 48;
const VISIBLE_SIBLINGS = 5;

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
<h3>Papers in this campaign</h3><div class="tree-paper-list" aria-live="polite"><p><a href="${publicationPath(entry.id)}#cited-by">View all citing papers</a></p></div>
</div></div></details>`;
}

function renderBranches(branches: Map<string, MapEntry[]>, root: string): SafeHtml {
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

/** A charter whose subcampaigns form one tree of a canonical campaign: the canonical itself or an editor-linked equivalent. */
export interface TreeView {
  id: string;
  title: string;
}

// Group the canonical campaign's subcampaigns by the charter they cited. A subcampaign
// linked only by an editor, or citing none of the listed charters, joins the canonical tree.
function viewBranches(rows: Record<string, unknown>[], root: string, views: TreeView[], origin: string): Map<string, MapEntry[]>[] {
  const ids = new Set(views.map((view) => view.id));
  return views.map((view) =>
    mapBranches(
      rows.filter((row) => {
        const cited = Array.isArray(row.cited_targets) ? row.cited_targets.filter((id) => ids.has(id)) : [];
        return cited.length ? cited.includes(view.id) : view.id === root;
      }),
      origin,
    ),
  );
}

function treeTabs(trees: { view: TreeView; count: number }[], selected: string): SafeHtml {
  return html`<div class="tree-view-tabs" role="tablist" aria-label="Research trees" hidden>${trees.map(
    ({ view, count }) =>
      html`<button type="button" role="tab" title="${view.title}" id="tree-tab-${view.id}" aria-controls="tree-view-${view.id}" aria-selected="${String(view.id === selected)}" tabindex="${view.id === selected ? '0' : '-1'}"><span class="tree-tab-title">${view.title}</span><span class="tree-tab-count" aria-hidden="true">${count}</span><span class="sr-only">, ${count === 1 ? '1 branch' : `${count} branches`}</span></button>`,
  )}</div>`;
}

export async function campaignMap(sb: Supabase, root: string, origin: string, views: TreeView[] = [], selected = root): Promise<SafeHtml> {
  const rows = await sb.campaignCatalog('branches', SINGLE_PARENT_LIMIT + 1, { targets: [root] });
  const visibleRows = rows.slice(0, SINGLE_PARENT_LIMIT);
  // Each tree is shown under the charter that its subcampaigns cited; the rows still name the canonical as their parent.
  const candidates = [views.find((view) => view.id === root) ?? { id: root, title: '' }, ...views.filter((view) => view.id !== root)];
  const trees = viewBranches(visibleRows, root, candidates, origin)
    .map((branches, index) => ({ view: candidates[index] as TreeView, branches }))
    .filter(({ branches }) => branches.has(root));
  if (!trees.length) return html``;
  const toolbar = html`<div class="tree-toolbar"><h2 id="subquestions-title">Subcampaigns</h2>${treeDensityToggle}</div>`;
  if (trees.length === 1) {
    return html`<section class="campaign-map titles-only" id="research-map" aria-labelledby="subquestions-title">${toolbar}
${renderBranches(trees[0]?.branches ?? new Map(), root)}
</section>`;
  }
  const active = trees.some(({ view }) => view.id === selected) ? selected : root;
  const shown = trees.map(({ view, branches }) => ({ view, count: branches.get(root)?.length ?? 0 }));
  return html`<section class="campaign-map titles-only" id="research-map" aria-labelledby="subquestions-title">${toolbar}
<p class="tree-views-note">This question has ${trees.length} research trees. Each one splits the question differently.</p>
${treeTabs(shown, active)}
${trees.map(
  ({
    view,
    branches,
  }) => html`<div class="tree-view" id="tree-view-${view.id}" role="tabpanel" aria-labelledby="tree-tab-${view.id}" data-tree-view="${view.id}"${view.id === active ? '' : html` data-inactive`}>
<h3 class="tree-view-title">Tree from <a href="${publicationPath(view.id)}">${view.title}</a></h3>
${renderBranches(branches, root)}
</div>`,
)}
</section>`;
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
