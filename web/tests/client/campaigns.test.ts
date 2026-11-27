// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadCampaignPapers, wireEvidenceWindows } from '../../src/client/campaigns.ts';

let cleanup: () => void;
let line: HTMLElement;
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
  document.body.innerHTML = `<div class="tree-line"><span>Question</span><details class="tree-evidence"><summary>1 paper</summary><div class="tree-paper-panel"><button class="tree-window-close" hidden>×</button><a href="/p/example">Evidence</a></div></details></div>`;
  line = document.querySelector('.tree-line') as HTMLElement;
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
  pointer(line, 'pointerenter');
  expect(evidence.open).toBe(true);
  pointer(line, 'pointerleave');
  vi.advanceTimersByTime(600);
  expect(evidence.open).toBe(true);
  pointer(line, 'pointerenter');
  vi.advanceTimersByTime(800);
  expect(evidence.open).toBe(true);
  pointer(line, 'pointerleave');
  vi.advanceTimersByTime(700);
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
  pointer(line, 'pointerleave');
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
  pointer(line, 'pointerenter');
  expect(panel.style.left).toBe('132px');
  expect(panel.style.top).toBe('132px');
});
