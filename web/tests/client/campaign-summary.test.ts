// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { liftCampaignSummary, summaryNodes } from '../../src/client/campaign-summary.ts';

function page(readme: string): HTMLElement {
  document.body.innerHTML = `<article class="publication publication-campaign">
<section class="campaign-summary" id="campaign-summary" hidden><h2>Summary</h2><div class="readme" data-campaign-summary></div></section>
<details class="campaign-charter"><summary>Read the full charter</summary>
<section id="reader-app" data-campaign><div class="readme-section"><div class="readme">${readme}</div></div></section>
</details></article>`;
  return document.querySelector('article') as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = '';
});

it('moves the section under a Summary heading out of the collapsed charter', () => {
  const root = page(`<h1>Campaign</h1><p>Intro.</p><h2 id="readme-summary">Summary</h2><p>Finding one.</p><ul><li>Point</li></ul>
<h3>Detail</h3><p>Nested detail.</p><h2>Methods</h2><p>How.</p>`);
  const link = root.querySelector('.readme p') as HTMLElement;
  expect(liftCampaignSummary(root)).toBe(true);
  const summary = root.querySelector('[data-campaign-summary]') as HTMLElement;
  expect(Array.from(summary.children, (node) => node.tagName)).toEqual(['P', 'UL', 'H3', 'P']);
  expect(summary.textContent).toContain('Finding one.');
  expect(summary.textContent).not.toContain('How.');
  expect((root.querySelector('.campaign-summary') as HTMLElement).hidden).toBe(false);
  const rest = root.querySelector('.campaign-charter .readme') as HTMLElement;
  expect(rest.querySelector('#readme-summary')).toBeNull();
  expect(rest.textContent).toContain('How.');
  expect(rest.textContent).not.toContain('Finding one.');
  // Nodes move rather than copy, so verified link handlers stay attached.
  expect(rest.contains(link)).toBe(true);
});

it('falls back to the first two paragraphs before the first section', () => {
  const readme = document.createElement('div');
  readme.innerHTML = '<h1>Campaign</h1><p>One.</p><p></p><p>Two.</p><p>Three.</p><h2>Scope</h2><p>Later.</p>';
  expect(summaryNodes(readme).nodes.map((node) => node.textContent)).toEqual(['One.', 'Two.']);
  readme.innerHTML = '<h2>Summary</h2><h2>Scope</h2><p>Later.</p>';
  expect(summaryNodes(readme).nodes).toEqual([]);
});

it('leaves the summary hidden when the README has no leading text', () => {
  const root = page('<h1>Campaign</h1><h2>Scope</h2><p>Later.</p>');
  expect(liftCampaignSummary(root)).toBe(false);
  expect((root.querySelector('.campaign-summary') as HTMLElement).hidden).toBe(true);
  expect(root.querySelector('.campaign-charter .readme')?.textContent).toContain('Later.');
});
