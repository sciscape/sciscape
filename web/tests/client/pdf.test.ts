// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const showPages = vi.hoisted(() => vi.fn());
vi.mock('../../src/client/paper-pages.ts', () => ({ showPaperPages: showPages }));
vi.mock('../../src/client/copy-link.ts', () => ({ shortenPublicationUrl: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  showPages.mockReset();
});

it.each([
  ['Version/18.6 Safari/605.1.15', true],
  ['Chrome/150.0.0.0 Safari/537.36', false],
])('opens the paper with the expected viewer for %s', async (agent, inPage) => {
  document.body.dataset.paper = JSON.stringify({ id: 'a'.repeat(64) });
  document.body.innerHTML =
    '<div><p role="status"></p><a id="paper-download" hidden></a></div><div id="paper-viewport"><iframe hidden></iframe></div>';
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL() {
        return 'blob:https://example.org/paper';
      }
    },
  );
  const bytes = new Uint8Array([1, 2]);
  vi.stubGlobal(
    'Worker',
    class {
      onmessage?: (event: { data: { bytes: Uint8Array } }) => Promise<void>;
      postMessage() {
        void this.onmessage?.({ data: { bytes } });
      }
      terminate() {}
    },
  );
  await import('../../src/client/pdf.ts');
  if (inPage) {
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('[role=status]')?.hidden).toBe(true));
    expect(showPages).toHaveBeenCalledWith(bytes, document.querySelector('#paper-viewport'));
    expect(document.querySelector('#paper-download')?.closest('[hidden]')).toBeNull();
  } else {
    expect(showPages).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')?.src).toBe('blob:https://example.org/paper#view=FitH');
  }
});
