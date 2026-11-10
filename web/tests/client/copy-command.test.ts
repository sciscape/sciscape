// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { wireCopyCommands } from '../../src/client/copy-command.ts';
import { publishingSidebar } from '../../src/html/layout.ts';

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = publishingSidebar('https://sciscape.test').value;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('copies the displayed commands exactly, including shell continuations and the current index origin', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  expect(document.querySelectorAll('button[data-copy-command][hidden]')).toHaveLength(5);
  wireCopyCommands(document);
  wireCopyCommands(document);
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy-command]')) {
    const code = document.getElementById(button.dataset.copyCommand ?? '');
    expect(button.hidden).toBe(false);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenLastCalledWith(code?.textContent);
    expect(button.dataset.copied).toBe('true');
    expect(button.querySelector('.copy-icon')).not.toBeNull();
    expect(button.getAttribute('aria-label')).toContain('Copy ');
  }
  expect(writeText).toHaveBeenCalledTimes(5);
  expect(writeText.mock.calls[4]?.[0]).toContain('--to https://sciscape.test \\\n');
  expect(writeText.mock.calls[4]?.[0]).toContain('--archive \\\n  https://github.com/OWNER/REPO');
  expect(document.getElementById('command-copy-status')?.textContent).toBe('Command copied');
  await vi.advanceTimersByTimeAsync(2000);
  expect(
    [...document.querySelectorAll('button[data-copy-command]')].every(
      (b) => !b.hasAttribute('data-copied') && b.getAttribute('title') === 'Copy command',
    ),
  ).toBe(true);
});

it('selects complete multiline commands for manual copying when clipboard access is unavailable', async () => {
  vi.stubGlobal('navigator', {});
  wireCopyCommands(document);
  for (const id of ['setup-sci', 'submit-sci']) {
    document.querySelector<HTMLButtonElement>(`[data-copy-command="${id}"]`)?.click();
    await vi.advanceTimersByTimeAsync(0);
    const code = document.getElementById(id);
    expect(window.getSelection()?.toString()).toBe(code?.textContent);
    expect(window.getSelection()?.toString()).toContain('\\\n');
    expect(document.activeElement).toBe(code?.closest('pre'));
  }
  expect(document.getElementById('command-copy-status')?.textContent).toBe('Command selected. Press Ctrl+C or Cmd+C to copy.');
});
