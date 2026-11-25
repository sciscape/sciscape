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

/** Native disclosures preserve keyboard access and work without JavaScript. */
export function campaignTree(tree: CampaignTree | null | undefined, visiblePublications: readonly string[] = []): SafeHtml {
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
    return html`<li class="tree-item"><details class="tree-node tree-node-${status}" open>
<summary><span class="tree-node-title">${node.title}</span><span class="tree-state">${NODE_STATUSES[status]}</span></summary>
<div class="tree-node-body"><p class="tree-scope">${node.scope}</p>
${node.result ? html`<p class="tree-result">${node.result}</p>` : html`<p class="tree-pending">No finding reported yet.</p>`}
${refs.length ? html`<div class="tree-evidence" aria-label="Supporting publications">${refs.map((ref, i) => html`<a href="${publicationPath(ref.slice(11))}">Paper ${i + 1}</a>`)}</div>` : ''}
${node.test ? html`<p class="tree-test"><span>Next test</span> ${node.test}</p>` : ''}
${node.split ? html`<p class="tree-split"><span>How this splits</span> ${node.split}</p>` : ''}
</div>
${children.length ? html`<ul class="tree-children">${children.map((child) => render(child, depth + 1, next))}</ul>` : ''}
</details></li>`;
  };
  return html`<div class="tiling-tree" aria-label="Orchestrator research tree"><ul class="tree-root">${render(root, 0, new Set())}</ul></div>`;
}
