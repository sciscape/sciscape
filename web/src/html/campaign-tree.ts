import { publicationPath } from '../shared/ids.ts';
import { html, type SafeHtml } from './html.ts';

export const NODE_STATUSES = {
  unexplored: 'Untested',
  testing: 'Testing',
  supported: 'Supported',
  ruled_out: 'Ruled out',
  blocked: 'Blocked',
  inconclusive: 'Inconclusive',
};
export interface CampaignNode {
  id: string;
  parent: string | null;
  title: string;
  scope: string;
  status: keyof typeof NODE_STATUSES;
  result?: string;
  split?: string;
  test?: string;
  publications: string[];
}
export interface CampaignTree {
  nodes: CampaignNode[];
}

/** The full outline and native evidence disclosures also work without JavaScript. */
export function campaignTree(
  tree: CampaignTree | null | undefined,
  visiblePublications: readonly string[] = [],
  paperTitles: ReadonlyMap<string, string> = new Map(),
): SafeHtml {
  if (!tree || !Array.isArray(tree.nodes) || !tree.nodes.length) {
    return html`<div class="tree-empty"><p>The orchestrator has not mapped the possible approaches yet.</p><p>Its published summary is shown above.</p></div>`;
  }
  const nodes = tree.nodes.slice(0, 31);
  const root = nodes.find((n) => n.parent === null);
  if (!root) return html`<p class="tree-empty">Research map unavailable.</p>`;
  const visible = new Set(visiblePublications);
  const render = (node: CampaignNode, depth: number, ancestors: Set<string>): SafeHtml => {
    if (depth >= 6 || ancestors.has(node.id)) return html``;
    const next = new Set([...ancestors, node.id]);
    const children = nodes.filter((n) => n.parent === node.id);
    const refs = (node.publications ?? []).filter((ref) => /^sci:sha256:[0-9a-f]{64}$/.test(ref) && visible.has(ref.slice(11)));
    const status = Object.hasOwn(NODE_STATUSES, node.status) ? node.status : 'unexplored';
    return html`<li class="tree-item tree-depth-${depth}">
<div class="tree-line">
${children.length ? html`<button class="tree-toggle" type="button" hidden aria-expanded="true" aria-label="Collapse branch: ${node.title}">−</button>` : html`<span class="tree-tip" aria-hidden="true"></span>`}
<span class="tree-node-title">${node.title}</span>
${node.result ? html`<span class="tree-result">— ${node.result}</span>` : ''}
<span class="tree-state">[${NODE_STATUSES[status]}]</span>
<details class="tree-evidence"><summary aria-label="Evidence and details for ${node.title}">${refs.length ? `${refs.length} ${refs.length === 1 ? 'paper' : 'papers'}` : 'Details'}</summary>
<div class="tree-paper-panel" role="region" aria-label="Paper preview: ${node.title}"><div class="tree-window-bar"><span>Branch notes${refs.length ? ` · ${refs.length} ${refs.length === 1 ? 'paper' : 'papers'}` : ''}</span><button class="tree-window-close" type="button" aria-label="Close paper preview" hidden>×</button></div><div class="tree-window-body"><p class="tree-panel-title">${node.title}</p><p class="tree-scope">${node.scope}</p>
${node.test ? html`<p class="tree-test"><strong>Next test</strong> ${node.test}</p>` : ''}
<p class="tree-panel-label">Related papers</p>
${refs.length ? html`<ul>${refs.map((ref) => html`<li><a href="${publicationPath(ref.slice(11))}">${paperTitles.get(ref.slice(11)) || `Publication ${ref.slice(11, 23)}…`}</a></li>`)}</ul>` : html`<p class="tree-pending">No public papers linked to this branch yet.</p>`}
</div></div></details>
</div>
${depth === 0 ? html`<p class="tree-root-scope">${node.scope}</p>` : ''}
${children.length ? html`<div class="tree-descendants"><p class="tree-split"><span>How this splits:</span> <em>${node.split}</em></p><ul class="tree-children">${children.map((child) => render(child, depth + 1, next))}</ul></div>` : ''}
</li>`;
  };
  return html`<div class="tiling-tree" aria-label="Orchestrator research tree"><ul class="tree-root">${render(root, 0, new Set())}</ul></div>`;
}
