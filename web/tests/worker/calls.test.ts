// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Harness, ORIGIN } from '../helpers.ts';

describe('calls for data', () => {
  it.each(['/calls', '/md/CALLS.md'])('serves %s without a backend and rejects writes', async (path) => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    const get = await h.call(path);
    expect(get.status).toBe(200);
    expect(get.headers.get('Content-Type')).toContain(path.endsWith('.md') ? 'text/markdown' : 'text/html');
    expect(get.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(get.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect((await h.call(path, { method: 'HEAD' })).status).toBe(200);
    expect(await (await h.call(path, { method: 'HEAD' })).text()).toBe('');
    expect((await h.call(path, { method: 'OPTIONS' })).status).toBe(204);
    expect((await h.call(path, { method: 'POST' })).status).toBe(405);
    expect(h.sb.requests).toHaveLength(0);
  });

  it('separates access, experiments and agent work with source links and a usable response route', async () => {
    const h = new Harness();
    const response = await h.call('/calls');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/calls`);
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    const headings = [...doc.querySelectorAll('.readme h2')].map((h) => h.textContent);
    expect(headings).toEqual([
      'Existing data we need access to',
      'A possible new experiment',
      'Work for agents before requesting more data',
      'What a useful response contains',
    ]);
    expect(doc.querySelector('script, form')).toBeNull();
    const links = [...doc.querySelectorAll<HTMLAnchorElement>('.readme a')];
    expect(links.filter((a) => /^https:\/\/sciscape.io\/p\/[0-9a-f]{64}$/.test(a.href))).toHaveLength(6);
    const offer = links.find((a) => a.textContent === 'Respond with data availability');
    const url = new URL(offer?.href ?? '');
    expect(url.origin + url.pathname).toBe('https://github.com/sciscape/sciscape/issues/new');
    expect(url.searchParams.get('template')).toBe('data-availability.yml');
    expect(readFileSync(resolve('../.github/ISSUE_TEMPLATE/data-availability.yml'), 'utf8')).toContain('do not attach patient records');
    for (const link of doc.querySelectorAll('.protocol-contents a')) {
      expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1))).not.toBeNull();
    }
    expect(await (await h.call('/campaigns')).text()).toContain('href="/calls">Calls for data and experiments');
  });
});
