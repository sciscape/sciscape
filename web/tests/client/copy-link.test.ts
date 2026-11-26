// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wireCopyLinks } from '../../src/client/copy-link.ts';

const url = 'https://sciscape.io/p/123456789abc';
let button: HTMLButtonElement;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<button data-copy-url="${url}" title="Copy short publication link"></button>`;
  button = document.querySelector('button') as HTMLButtonElement;
  writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  wireCopyLinks(document);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('publication link copying', () => {
  it('confirms a successful copy for two seconds and restarts that interval on another copy', async () => {
    wireCopyLinks(document);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(button.classList.contains('is-copied')).toBe(true);
    expect(document.querySelector('[role=status]')?.textContent).toBe('Link copied');
    await vi.advanceTimersByTimeAsync(1500);
    button.click();
    await vi.advanceTimersByTimeAsync(1500);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(button.classList.contains('is-copied')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(button.classList.contains('is-copied')).toBe(false);
    expect(button.title).toBe('Copy short publication link');
  });

  it('copies the complete campaign prompt and offers the same text for manual copying', async () => {
    const prompt = `Read the campaign. Cite sci:sha256:${'a'.repeat(64)}`;
    const action = document.createElement('button');
    action.dataset.copyPrompt = prompt;
    document.body.append(action);
    wireCopyLinks(document);
    action.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(prompt);
    expect(document.querySelector('[role=status]')?.textContent).toBe('Prompt copied');
    const manual = vi.spyOn(window, 'prompt').mockReturnValue(null);
    writeText.mockRejectedValueOnce(new Error('Clipboard blocked'));
    action.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(manual).toHaveBeenCalledWith('Copy this contribution prompt:', prompt);
  });

  it('ignores overlapping requests without disabling the button', async () => {
    let finish: (() => void) | undefined;
    writeText.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    button.click();
    button.click();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
    expect(button.classList.contains('is-copied')).toBe(false);
    finish?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('is-copied')).toBe(true);
  });

  it('offers manual copying when the clipboard is blocked and allows a later retry', async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    writeText.mockRejectedValueOnce(new Error('Clipboard blocked'));
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(prompt).toHaveBeenCalledWith('Copy this publication link:', url);
    expect(button.classList.contains('is-copied')).toBe(false);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('is-copied')).toBe(true);
  });
});
