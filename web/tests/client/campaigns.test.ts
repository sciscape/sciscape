// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadCampaignPapers, wireEvidenceWindows, wireTreeDensity } from '../../src/client/campaigns.ts';
import { treeDensityToggle } from '../../src/routes/campaign-map.ts';

let cleanup: () => void;
let line: HTMLElement;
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
  line = document.querySelector('.tree-line') as HTMLElement;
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
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect(evidence.open).toBe(true);
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(600);
  expect(evidence.open).toBe(true);
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(300);
  vi.advanceTimersByTime(800);
  expect(evidence.open).toBe(true);
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(1200);
  expect(evidence.open).toBe(true);
  expect(evidence.querySelector('.tree-paper-panel')?.classList.contains('is-fading')).toBe(true);
  vi.advanceTimersByTime(400);
  expect(evidence.open).toBe(false);
});
it('closes explicitly without reopening on restored focus and supports a new activation', () => {
  summary.focus();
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
  expect(evidence.open).toBe(true);
});
it('keeps a keyboard reader open after the pointer leaves and closes on outside click', () => {
  summary.focus();
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(1000);
  expect(evidence.open).toBe(true);
  document.body.click();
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
  expect(list.querySelector('a')).toBeNull();
  const controller = new AbortController();
  await loadCampaignPapers(evidence, controller.signal, async () => {
    controller.abort();
    return Response.json({ papers: [], has_more: false });
  });
  expect(list.textContent).toBe('Loading citing papers…');
});

it('anchors a mouse preview beside the hovered question rather than the far-away paper count', () => {
  vi.spyOn(line, 'getBoundingClientRect').mockReturnValue({
    left: 100,
    top: 100,
    right: 1000,
    bottom: 130,
    width: 900,
    height: 30,
  } as DOMRect);
  vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue({
    left: 950,
    top: 100,
    right: 1000,
    bottom: 130,
    width: 50,
    height: 30,
  } as DOMRect);
  const panel = evidence.querySelector('.tree-paper-panel') as HTMLElement;
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ width: 460, height: 280 } as DOMRect);
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect(panel.style.left).toBe('132px');
  expect(panel.style.top).toBe('132px');
});

it('does not open while passing over a link briefly', () => {
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(200);
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(2000);
  expect(evidence.open).toBe(false);
});
it('cancels a fade on panel re-entry, allows reading, and preserves its position', () => {
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(300);
  const panel = evidence.querySelector('.tree-paper-panel') as HTMLElement;
  const original = [panel.style.left, panel.style.top];
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(1300);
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
  pointer(question, 'pointerenter');
  vi.advanceTimersByTime(300);
  expect([panel.style.left, panel.style.top]).toEqual(original);
  pointer(question, 'pointerleave');
  vi.advanceTimersByTime(1600);
  expect(evidence.open).toBe(false);
});
it.each(['campaign-directory', 'campaign-map'])('toggles titles-only mode in the %s', (treeClass) => {
  const tree = document.createElement('div');
  tree.className = treeClass;
  tree.innerHTML = treeDensityToggle.value;
  document.body.append(tree);
  const unwire = wireTreeDensity();
  const control = tree.querySelector('button') as HTMLButtonElement;
  expect(control.hidden).toBe(false);
  expect(control.title).toBe('Hide descriptions');
  expect(control.getAttribute('aria-pressed')).toBe('false');
  control.click();
  expect(tree.classList.contains('titles-only')).toBe(true);
  expect(control.getAttribute('aria-pressed')).toBe('true');
  expect(control.getAttribute('aria-label')).toBe('Titles only');
  expect(control.title).toBe('Show descriptions');
  control.click();
  expect(tree.classList.contains('titles-only')).toBe(false);
  expect(control.getAttribute('aria-pressed')).toBe('false');
  expect(control.title).toBe('Hide descriptions');
  unwire();
});
