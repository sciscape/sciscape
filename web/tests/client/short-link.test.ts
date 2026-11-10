// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortenPublicationUrl } from '../../src/client/copy-link.ts';

const id = 'a'.repeat(64);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('publication address-bar shortening', () => {
  it('replaces the current history entry, preserves the query and anchor, and updates the copy action', async () => {
    history.replaceState({ example: 1 }, '', `/p/${id}?in_after=${'b'.repeat(64)}.2#cited-by`);
    document.body.innerHTML = `<button data-copy-url="${location.origin}/p/${id}"></button>`;
    const length = history.length;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ path: '/p/aaaaaaaaaaaa' })),
    );
    await shortenPublicationUrl(id);
    expect(location.pathname).toBe('/p/aaaaaaaaaaaa');
    expect(location.search).toBe(`?in_after=${'b'.repeat(64)}.2`);
    expect(location.hash).toBe('#cited-by');
    expect(history.state).toEqual({ example: 1 });
    expect(history.length).toBe(length);
    expect(document.querySelector('button')?.dataset.copyUrl).toBe(`${location.origin}/p/aaaaaaaaaaaa`);
  });
  it.each([null, '/p/bbbbbbbbbbbb', 'https://elsewhere.test/p/aaaaaaaaaaaa'])('leaves the URL unchanged for %s', async (path) => {
    history.replaceState(null, '', `/p/${id}`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ path })),
    );
    await shortenPublicationUrl(id);
    expect(location.pathname).toBe(`/p/${id}`);
  });
  it('keeps the full URL when lookup fails', async () => {
    history.replaceState(null, '', `/p/${id}`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    await shortenPublicationUrl(id);
    expect(location.pathname).toBe(`/p/${id}`);
  });
});
