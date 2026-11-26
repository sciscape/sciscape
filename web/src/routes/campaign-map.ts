import { keyX } from '../html/components.ts';
import { html, type SafeHtml } from '../html/html.ts';
import { campaignCategoryFilter } from '../shared/campaign-category.ts';
import { isDigest, publicationPath } from '../shared/ids.ts';
import type { Supabase } from '../supabase.ts';

// Bound both the response and the Worker subrequests. Each campaign also has its own full, paginated citations feed.
const MAP_LEVELS = 4;
const PARENTS_PER_LEVEL = 24;
const ROWS_PER_QUERY = 48;
const VISIBLE_SIBLINGS = 5;

interface MapEntry {
  id: string;
  title: string;
  signer: string | null;
}

function citingCampaigns(sb: Supabase, parents: string[]) {
  return sb.catalog('publications', [
    ['select', 'id,title,public_key,mentions:citations!inner(target_key)'],
    ['mentions.target_key', `in.(${parents.map((id) => `sci:sha256:${id}`).join(',')})`],
    campaignCategoryFilter(true),
    ['revoked', 'eq.false'],
    ['order', 'campaign_activity_at.desc,id.desc'],
    ['limit', String(ROWS_PER_QUERY + 1)],
  ]);
}

async function loadBranches(sb: Supabase, roots: string[]) {
  const branches = new Map<string, MapEntry[]>();
  const discovered = new Set(roots);
  let frontier = roots;
  let partial = false;
  for (let level = 0; level < MAP_LEVELS && frontier.length; level++) {
    const parents = frontier.slice(0, PARENTS_PER_LEVEL);
    partial ||= parents.length < frontier.length;
    const rows = await citingCampaigns(sb, parents);
    partial ||= rows.length > ROWS_PER_QUERY;
    frontier = [];
    for (const row of rows.slice(0, ROWS_PER_QUERY)) {
      if (!isDigest(row.id) || !Array.isArray(row.mentions)) continue;
      const entry = { id: row.id, title: String(row.title), signer: keyX(row.public_key) };
      const targets = new Set(row.mentions.map((citation) => citation.target_key));
      for (const parent of parents) {
        if (!targets.has(`sci:sha256:${parent}`)) continue;
        const siblings = branches.get(parent) ?? [];
        siblings.push(entry);
        branches.set(parent, siblings);
      }
      if (!discovered.has(row.id)) {
        discovered.add(row.id);
        frontier.push(row.id);
      }
    }
  }
  return { branches, partial: partial || frontier.length > 0 };
}

function renderBranches(branches: Map<string, MapEntry[]>, root: string): SafeHtml {
  // Show every observed parent edge. Expand shared subtrees once to keep diamond-shaped maps readable.
  const expanded = new Set([root]);
  function children(parent: string): SafeHtml {
    const entries = branches.get(parent);
    if (!entries?.length) return html``;
    const links = entries.map((entry) => {
      const expand = !expanded.has(entry.id);
      expanded.add(entry.id);
      return html`<li><a href="${publicationPath(entry.id)}" title="${entry.signer ? `Signed by ${entry.signer}` : entry.title}">${entry.title}</a>
${expand ? children(entry.id) : ''}</li>`;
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
  return children(root);
}

export async function campaignMap(sb: Supabase, root: string): Promise<SafeHtml> {
  const { branches, partial } = await loadBranches(sb, [root]);
  if (!branches.has(root)) return html``;
  return html`<section class="campaign-map" id="research-map" aria-labelledby="subquestions-title"><h2 id="subquestions-title">Subcampaigns</h2>
${renderBranches(branches, root)}
${partial ? html`<p class="small">Open a subcampaign to explore more of its branch.</p>` : ''}
</section>`;
}

export async function campaignDirectory(sb: Supabase, roots: Record<string, unknown>[]): Promise<SafeHtml> {
  const { branches, partial } = await loadBranches(
    sb,
    roots.map((row) => String(row.id)),
  );
  return html`<div class="campaign-map map-roots">${roots.map((row) => {
    const id = String(row.id);
    return html`<article><h2><a href="${publicationPath(id)}">${String(row.title)}</a></h2>
${row.abstract ? html`<p class="map-abstract">${String(row.abstract)}</p>` : ''}
${renderBranches(branches, id)}</article>`;
  })}</div>${partial ? html`<p class="small muted">Open a campaign to explore more of its branch.</p>` : ''}`;
}
