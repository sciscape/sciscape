import { h } from './dom.ts';
import type { VerifiedView } from './model.ts';

const PATH = 'files/sciscape/agents.json';

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= 128 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

/** Optional publisher disclosure. Only display bytes verified against this paper's manifest. */
export async function showResearchAgents(view: VerifiedView, before: HTMLElement): Promise<void> {
  const entry = view.manifest.files.get(PATH);
  if (!entry || entry.bytes > 8192) return;
  try {
    const bytes = await view.readFile(PATH);
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(record?.agents) || !record.agents.length || record.agents.length > 16) return;
    const list = h('ul', { className: 'plain-list' });
    for (const agent of record.agents) {
      if (!isLabel(agent?.tool) || (agent.model !== undefined && !isLabel(agent.model))) return;
      const row = h('li', {}, h('bdi', { text: agent.tool.trim() }));
      if (agent.model) row.append(' · ', h('bdi', { text: agent.model.trim() }));
      list.append(row);
    }
    before.before(
      h('section', {}, h('h2', { text: 'Research agents' }), list, h('p', { className: 'small muted', text: 'Publisher-reported' })),
    );
  } catch {
    // Missing archive bytes or malformed optional JSON must not prevent reading the paper.
  }
}
