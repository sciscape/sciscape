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
    const paperLink = `${location.origin}/p/${'b'.repeat(12)}`;
    document.body.innerHTML = `<button data-copy-url="${location.origin}/p/${id}"></button><article class="pub"><button data-copy-url="${paperLink}"></button></article><button data-copy-prompt="sci:sha256:${id}"></button>`;
    const length = history.length;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ path: '/p/aaaaaaaaaaaa' })),
    );
    await shortenPublicationUrl(id);
    expect(location.pathname).toBe('/p/aaaaaaaaaaaa');
    expect(document.querySelector('.pub button')?.getAttribute('data-copy-url')).toBe(paperLink);
    expect(document.querySelector('[data-copy-prompt]')?.getAttribute('data-copy-prompt')).toBe(`sci:sha256:${id}`);
    expect(location.search).toBe(`?in_after=${'b'.repeat(64)}.2`);
    expect(location.hash).toBe('#cited-by');
    expect(history.state).toEqual({ example: 1 });
    expect(history.length).toBe(length);
    expect(document.querySelector('button')?.dataset.copyUrl).toBe(`${location.origin}/p/aaaaaaaaaaaa`);
  });
  it.each([
    [true, '/pdf/aaaaaaaaaaaa'],
    [false, `/pdf/${id}`],
  ])('shortens only a unique PDF address (%s)', async (unique, path) => {
    history.replaceState({ paper: true }, '', `/pdf/${id}?example=1#page=2`);
    const length = history.length;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ path: unique ? '/p/aaaaaaaaaaaa' : null })),
    );
    await shortenPublicationUrl(id, 'pdf');
    expect(location.pathname).toBe(path);
    expect(location.search + location.hash).toBe('?example=1#page=2');
    expect(history.state).toEqual({ paper: true });
    expect(history.length).toBe(length);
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
