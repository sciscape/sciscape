/**
 * Campaign pages show the signed README's summary openly and keep the rest
 * behind "Read the full charter". Sciscape stores no README copy, so this runs
 * after the reader has fetched, verified, and rendered the README.
 */

const SUMMARY_HEADING = /^(summary|overview|tl;?dr)\s*:?$/i;
/** Paragraphs used when the README has no summary heading. */
const LEAD_PARAGRAPHS = 2;

function headingLevel(node: Element): number {
  const match = /^H([1-6])$/.exec(node.tagName);
  return match ? Number(match[1]) : 0;
}

/**
 * The README nodes to show as the summary: the section under the first
 * "Summary" (or "Overview") heading, or else the first paragraphs before the
 * first section heading. Returns the heading separately so the caller can drop it.
 */
export function summaryNodes(readme: Element): { heading: Element | null; nodes: Element[] } {
  const children = Array.from(readme.children);
  const start = children.findIndex((node) => headingLevel(node) > 0 && SUMMARY_HEADING.test(node.textContent?.trim() ?? ''));
  if (start >= 0) {
    const heading = children[start] as Element;
    const level = headingLevel(heading);
    const nodes: Element[] = [];
    for (const node of children.slice(start + 1)) {
      const nodeLevel = headingLevel(node);
      if (nodeLevel > 0 && nodeLevel <= level) break;
      nodes.push(node);
    }
    if (nodes.length) return { heading, nodes };
  }
  const nodes: Element[] = [];
  for (const node of children) {
    const level = headingLevel(node);
    if (level === 1 && nodes.length === 0) continue;
    if (level > 0 || nodes.length >= LEAD_PARAGRAPHS) break;
    if (node.tagName === 'P' && node.textContent?.trim()) nodes.push(node);
  }
  return { heading: null, nodes };
}

/** Move the summary out of the collapsed charter into the open summary section. */
export function liftCampaignSummary(page: ParentNode): boolean {
  const section = page.querySelector<HTMLElement>('.campaign-summary');
  const target = section?.querySelector<HTMLElement>('[data-campaign-summary]');
  const readme = page.querySelector<HTMLElement>('.campaign-charter .readme-section .readme');
  if (!section || !target || !readme) return false;
  const { heading, nodes } = summaryNodes(readme);
  if (!nodes.length) {
    section.hidden = true;
    return false;
  }
  // Moving keeps the reader's verified link handlers and image URLs.
  target.replaceChildren(...nodes);
  heading?.remove();
  section.hidden = false;
  return true;
}
