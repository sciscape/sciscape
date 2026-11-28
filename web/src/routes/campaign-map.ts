import { html, type SafeHtml } from '../html/html.ts';
import { publicationActions, publicationByline } from '../html/publication-row.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { isDigest, publicationPath } from '../shared/ids.ts';
import type { Supabase } from '../supabase.ts';

// Bound both the response and the Worker subrequests. Each campaign also has its own full, paginated citations feed.
const MAP_LEVELS = 4;
const PARENTS_PER_LEVEL = 24;
const SINGLE_PARENT_LIMIT = 48;
const BATCH_PARENT_LIMIT = 12;
const VISIBLE_SIBLINGS = 5;

export const treeDensityToggle = html`<button type="button" data-tree-density aria-label="Titles only" aria-pressed="false" title="Hide descriptions" hidden>
<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12 5-5 5 5"/></svg>
</button>`;

const previewEye = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></svg>`;

interface MapEntry {
  id: string;
  title: string;
  abstract: string;
  papers: number | null;
  actions?: SafeHtml;
}

async function loadBranches(sb: Supabase, roots: string[], directoryOrigin?: string) {
  const branches = new Map<string, MapEntry[]>();
  const discovered = new Set(roots);
  let frontier = roots;
  let partial = false;
  for (let level = 0; level < MAP_LEVELS && frontier.length; level++) {
    const parents = frontier.slice(0, PARENTS_PER_LEVEL);
    partial ||= parents.length < frontier.length;
    const limit = parents.length === 1 ? SINGLE_PARENT_LIMIT : BATCH_PARENT_LIMIT;
    const rows = await sb.campaignCatalog('branches', limit + 1, { targets: parents });
    frontier = [];
    for (const row of rows) {
      if (!isDigest(row.id) || !Array.isArray(row.targets)) continue;
      const entry = {
        id: row.id,
        title: campaignDisplayTitle(String(row.title)),
        abstract: typeof row.abstract === 'string' ? row.abstract : '',
        papers: Number.isSafeInteger(row.citing_papers) && Number(row.citing_papers) >= 0 ? Number(row.citing_papers) : null,
        actions: directoryOrigin ? publicationActions(row.id, directoryOrigin) : undefined,
      };
      const targets = new Set(row.targets);
      let linked = false;
      for (const parent of parents) {
        if (!targets.has(`sci:sha256:${parent}`)) continue;
        const siblings = branches.get(parent) ?? [];
        if (siblings.length >= limit) {
          partial = true;
          continue;
        }
        siblings.push(entry);
        linked = true;
        branches.set(parent, siblings);
      }
      if (linked && !discovered.has(row.id)) {
        discovered.add(row.id);
        frontier.push(row.id);
      }
    }
  }
  return { branches, partial: partial || frontier.length > 0 };
}

function evidenceWindow(entry: Pick<MapEntry, 'id' | 'title' | 'abstract' | 'papers'>): SafeHtml {
  return html`<details class="tree-evidence" data-campaign-id="${entry.id}"><summary aria-label="Preview papers for ${entry.title}">${previewEye}${entry.papers ? `${entry.papers} ${entry.papers === 1 ? 'paper' : 'papers'}` : 'Preview'}</summary>
<div class="tree-paper-panel" role="region" aria-label="Paper preview: ${entry.title}">
<div class="tree-window-bar"><span>Paper preview</span><button class="tree-window-close" type="button" aria-label="Close paper preview" hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg></button></div>
<div class="tree-window-body"><p class="tree-window-title">${entry.title}</p>${entry.abstract ? html`<p class="tree-window-abstract">${entry.abstract}</p>` : ''}
<h3>Papers citing this question</h3><div class="tree-paper-list" aria-live="polite"><p><a href="${publicationPath(entry.id)}#cited-by">View all citing papers</a></p></div>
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
      return html`<li class="tree-item tree-depth-${depth}"><div class="tree-line"><div class="tree-question-preview"><a class="tree-question" href="${publicationPath(entry.id)}">${entry.title}</a>${evidenceWindow(entry)}</div>${entry.actions ? html`<span class="tree-actions">${entry.actions}</span>` : ''}</div>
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

export async function campaignMap(sb: Supabase, root: string): Promise<SafeHtml> {
  const { branches, partial } = await loadBranches(sb, [root]);
  if (!branches.has(root)) return html``;
  return html`<section class="campaign-map" id="research-map" aria-labelledby="subquestions-title"><div class="tree-toolbar"><h2 id="subquestions-title">Subcampaigns</h2>${treeDensityToggle}</div>
${renderBranches(branches, root)}
${partial ? html`<p class="small">Open a subcampaign to explore more of its branch.</p>` : ''}
</section>`;
}

export async function campaignDirectory(sb: Supabase, roots: Record<string, unknown>[], origin: string): Promise<SafeHtml> {
  const { branches, partial } = await loadBranches(
    sb,
    roots.map((row) => String(row.id)),
    origin,
  );
  return html`<div class="campaign-map map-roots">${roots.map((row) => {
    const id = String(row.id);
    const title = campaignDisplayTitle(String(row.title));
    return html`<article class="tree-depth-0" id="campaign-${id}"><div class="tree-line"><h2><a href="${publicationPath(id)}">${title}</a></h2>${evidenceWindow({ id, title, abstract: typeof row.abstract === 'string' ? row.abstract : '', papers: Number.isSafeInteger(row.citing_papers) && Number(row.citing_papers) >= 0 ? Number(row.citing_papers) : null })}</div>
${publicationByline(row, id, origin)}
${row.abstract ? html`<p class="map-abstract">${String(row.abstract)}</p>` : ''}
${renderBranches(branches, id)}</article>`;
  })}</div>${partial ? html`<p class="small muted">Open a campaign to explore more of its branch.</p>` : ''}`;
}
