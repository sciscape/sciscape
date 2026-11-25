// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wireEvidenceWindows } from '../../src/client/campaigns.ts';

let cleanup: () => void;
let line: HTMLElement;
let evidence: HTMLDetailsElement;
let summary: HTMLElement;
let close: HTMLButtonElement;
function pointer(target: Element, type: string) {
  const event = new Event(type);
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
