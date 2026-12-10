// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { startCountdown } from '../../src/client/gaia-dr4.ts';

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

it('ticks the countdown every second and stops at the release', () => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div data-dr4-countdown="2026-12-02T11:00:00Z">
<span data-unit="days">00</span><span data-unit="hours">00</span><span data-unit="minutes">00</span><span data-unit="seconds">00</span></div>`;
  let now = Date.parse('2026-12-01T09:58:58Z');
  const stop = startCountdown(document, () => now);
  const text = () => [...document.querySelectorAll('[data-unit]')].map((el) => el.textContent).join(':');
  expect(text()).toBe('01:01:01:02');
  now += 1000;
  vi.advanceTimersByTime(1000);
  expect(text()).toBe('01:01:01:01');
  now = Date.parse('2026-12-02T11:00:05Z');
  vi.advanceTimersByTime(1000);
  expect(text()).toBe('00:00:00:00');
  expect(document.querySelector('[data-dr4-countdown]')?.classList.contains('dr4-countdown-done')).toBe(true);
  stop();
});

it('does nothing without a countdown on the page', () => {
  document.body.innerHTML = '<p>No timer</p>';
  expect(() => startCountdown(document)()).not.toThrow();
});
