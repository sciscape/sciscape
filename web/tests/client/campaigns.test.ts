// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadCampaignPapers, wireEvidenceWindows, wireTreeDensity, wireTreeViews } from '../../src/client/campaigns.ts';
import { treeDensityToggle } from '../../src/routes/campaign-map.ts';

let cleanup: () => void;
let question: HTMLElement;
let evidence: HTMLDetailsElement;
let summary: HTMLElement;
let close: HTMLButtonElement;
function pointer(target: Element, type: string) {
  const event = new MouseEvent(type, { clientX: 120, clientY: 120 });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(event);
}
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div class="tree-line"><a class="tree-question" href="/p/question">Question</a><details class="tree-evidence"><summary>1 paper</summary><div class="tree-paper-panel"><button class="tree-window-close" hidden>×</button><a href="/p/example">Evidence</a></div></details></div>`;
  question = document.querySelector('.tree-question') as HTMLElement;
  evidence = document.querySelector('details') as HTMLDetailsElement;
  summary = document.querySelector('summary') as HTMLElement;
  close = document.querySelector('button') as HTMLButtonElement;
  cleanup = wireEvidenceWindows();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = '';
});
it('keeps the window open across a pointer gap and dismisses after a fresh leave delay', () => {
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect(evidence.open).toBe(true);
  pointer(summary, 'pointerleave');
  vi.advanceTimersByTime(175);
  expect(evidence.open).toBe(true);
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(300);
  vi.advanceTimersByTime(800);
  expect(evidence.open).toBe(true);
  pointer(summary, 'pointerleave');
  vi.advanceTimersByTime(350);
  expect(evidence.open).toBe(true);
  expect(evidence.querySelector('.tree-paper-panel')?.classList.contains('is-fading')).toBe(true);
  vi.advanceTimersByTime(120);
  expect(evidence.open).toBe(false);
});
it('closes explicitly without reopening on restored focus and supports a new activation', () => {
  summary.focus();
  expect(evidence.open).toBe(false);
  summary.click();
  expect(evidence.open).toBe(true);
  close.focus();
  close.click();
  expect(evidence.open).toBe(false);
  expect(document.activeElement).toBe(summary);
  summary.click();
  expect(evidence.open).toBe(true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(evidence.open).toBe(false);
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  summary.focus();
  expect(evidence.open).toBe(false);
});
it('keeps an explicitly opened preview up when pointer and focus leave', () => {
  summary.focus();
  summary.click();
  pointer(summary, 'pointerleave');
  summary.blur();
  vi.advanceTimersByTime(1000);
  expect(evidence.open).toBe(true);
  document.body.click();
  expect(evidence.open).toBe(false);
  summary.click();
  const otherRow = document.createElement('div');
  otherRow.className = 'tree-line';
  document.body.append(otherRow);
  otherRow.click();
  expect(evidence.open).toBe(false);
});

it('renders catalog text literally and builds only local paper links', async () => {
  evidence.dataset.campaignId = 'a'.repeat(64);
  const list = document.createElement('div');
  list.className = 'tree-paper-list';
  evidence.append(list);
  const fetcher = vi.fn(async () =>
    Response.json({
      papers: [{ id: 'b'.repeat(64), title: '<img src=x onerror=alert(1)>', abstract: '<script>example</script>' }],
      has_more: false,
    }),
  );
  await loadCampaignPapers(evidence, new AbortController().signal, fetcher);
  expect(list.querySelector('img, script')).toBeNull();
  expect(list.querySelector('a')?.getAttribute('href')).toBe(`/p/${'b'.repeat(64)}`);
  expect(list.textContent).toContain('<script>example</script>');
});
it('distinguishes no papers, failed data, and a cancelled request', async () => {
  evidence.dataset.campaignId = 'a'.repeat(64);
  const list = document.createElement('div');
  list.className = 'tree-paper-list';
  evidence.append(list);
  await loadCampaignPapers(evidence, new AbortController().signal, async () => Response.json({ papers: [], has_more: false }));
  expect(list.textContent).toContain('No public papers');
  await loadCampaignPapers(evidence, new AbortController().signal, async () =>
    Response.json({ papers: [{ id: 'javascript:alert(1)' }], has_more: false }),
  );
  expect(list.textContent).toContain('unavailable');
  expect(list.querySelector('a')?.getAttribute('href')).toBe(`/p/${'a'.repeat(64)}#cited-by`);
  const controller = new AbortController();
  await loadCampaignPapers(evidence, controller.signal, async () => {
    controller.abort();
    return Response.json({ papers: [], has_more: false });
  });
  expect(list.textContent).toBe('Loading citing papers…');
});

it('anchors a mouse preview beside the hovered paper count', () => {
  vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 100,
    right: 150,
    bottom: 130,
    width: 50,
    height: 30,
  } as DOMRect);
  const panel = evidence.querySelector('.tree-paper-panel') as HTMLElement;
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ width: 460, height: 280 } as DOMRect);
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect(panel.style.left).toBe('132px');
  expect(panel.style.top).toBe('132px');
  expect(panel.style.height).toBe('');
});

it('leaves campaign links alone and waits before opening on the paper count', () => {
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(1000);
  expect(evidence.open).toBe(false);
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(200);
  pointer(summary, 'pointerleave');
  vi.advanceTimersByTime(2000);
  expect(evidence.open).toBe(false);
});
it('cancels a fade on panel re-entry, allows reading, and preserves its position', () => {
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(300);
  const panel = evidence.querySelector('.tree-paper-panel') as HTMLElement;
  const original = [panel.style.left, panel.style.top];
  pointer(summary, 'pointerleave');
  vi.advanceTimersByTime(400);
  expect(panel.classList.contains('is-fading')).toBe(true);
  pointer(panel, 'pointerenter');
  expect(panel.classList.contains('is-fading')).toBe(false);
  panel.dispatchEvent(new WheelEvent('wheel', { deltaY: 200 }));
  window.dispatchEvent(new Event('scroll'));
  pointer(panel, 'pointermove');
  vi.advanceTimersByTime(2500);
  expect(evidence.open).toBe(true);
  expect([panel.style.left, panel.style.top]).toEqual(original);
  pointer(panel, 'pointerleave');
  pointer(summary, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect([panel.style.left, panel.style.top]).toEqual(original);
  pointer(summary, 'pointerleave');
  vi.advanceTimersByTime(470);
  expect(evidence.open).toBe(false);
});
it.each(['campaign-directory', 'campaign-map titles-only'])('toggles titles-only mode in the %s', (treeClass) => {
  const tree = document.createElement('div');
  tree.className = treeClass;
  const compactByDefault = tree.classList.contains('titles-only');
  tree.innerHTML = treeDensityToggle.value;
  document.body.append(tree);
  const unwire = wireTreeDensity();
  const control = tree.querySelector('button') as HTMLButtonElement;
  expect(control.hidden).toBe(false);
  expect(control.title).toBe(compactByDefault ? 'Show descriptions' : 'Hide descriptions');
  expect(control.getAttribute('aria-pressed')).toBe(String(compactByDefault));
  control.click();
  expect(tree.classList.contains('titles-only')).toBe(!compactByDefault);
  expect(control.getAttribute('aria-pressed')).toBe(String(!compactByDefault));
  expect(control.getAttribute('aria-label')).toBe('Titles only');
  expect(control.title).toBe(compactByDefault ? 'Hide descriptions' : 'Show descriptions');
  control.click();
  expect(tree.classList.contains('titles-only')).toBe(compactByDefault);
  expect(control.getAttribute('aria-pressed')).toBe(String(compactByDefault));
  unwire();
});

it('shows one research tree at a time once tabs are wired', () => {
  document.body.innerHTML = `<section class="campaign-map"><div class="tree-view-tabs" role="tablist" hidden>
<button type="button" role="tab" id="tree-tab-a" aria-controls="tree-view-a" aria-selected="false" tabindex="-1">A</button>
<button type="button" role="tab" id="tree-tab-b" aria-controls="tree-view-b" aria-selected="true" tabindex="0">B</button></div>
<div class="tree-view" id="tree-view-a" role="tabpanel">Tree A</div><div class="tree-view" id="tree-view-b" role="tabpanel">Tree B</div></section>`;
  const unwire = wireTreeViews();
  const [first, second] = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')] as [HTMLButtonElement, HTMLButtonElement];
  const panelA = document.getElementById('tree-view-a') as HTMLElement;
  const panelB = document.getElementById('tree-view-b') as HTMLElement;
  expect((document.querySelector('[role="tablist"]') as HTMLElement).hidden).toBe(false);
  expect(document.querySelector('.campaign-map')?.classList.contains('tree-views-tabbed')).toBe(true);
  expect([panelA.hidden, panelB.hidden]).toEqual([true, false]);
  first.click();
  expect([panelA.hidden, panelB.hidden]).toEqual([false, true]);
  expect(first.getAttribute('aria-selected')).toBe('true');
  expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect([panelA.hidden, panelB.hidden]).toEqual([true, false]);
  expect(document.activeElement).toBe(second);
  unwire();
});
