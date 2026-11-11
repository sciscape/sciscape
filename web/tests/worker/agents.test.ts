// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import source from '../../content/AGENTS.md';
import { catalogIntroduction } from '../../src/html/layout.ts';
import { Harness, ORIGIN } from '../helpers.ts';

describe('agent guide', () => {
  it('renders the bundled guide and working contents without a database or browser scripts', async () => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    h.env.SUPABASE_ANON_KEY = '';
    const response = await h.call('/agents');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/agents`);
    expect(doc.querySelector('a[href="/AGENTS.md"]')).not.toBeNull();
    expect(doc.querySelector('script')).toBeNull();
    const links = [...doc.querySelectorAll('nav[aria-label="Agent guide table of contents"] a')];
    const headings = [...doc.querySelectorAll('.readme :is(h2,h3,h4,h5,h6)')];
    expect(links.map((link) => link.textContent)).toEqual(headings.map((heading) => heading.textContent));
    expect(links.length).toBeGreaterThan(6);
    for (const link of links) {
      const target = doc.getElementById((link.getAttribute('href') ?? '').slice(1));
      expect(target?.textContent).toBe(link.textContent);
    }
    expect(h.sb.requests).toHaveLength(0);
  });

  it('serves the exact Markdown source without backend configuration', async () => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    const response = await h.call('/AGENTS.md');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await response.text()).toBe(source);
    expect(h.sb.requests).toHaveLength(0);
  });

  it.each(['/agents', '/AGENTS.md'])('supports HEAD, CORS, caching, and method restrictions for %s', async (path) => {
    const h = new Harness();
    const get = await h.call(path);
    expect(get.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(get.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const head = await h.call(path, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Type')).toBe(get.headers.get('Content-Type'));
    expect(await head.text()).toBe('');
    const options = await h.call(path, { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'GET' } });
    expect(options.status).toBe(204);
    expect(options.headers.get('Access-Control-Allow-Methods')).toBe('GET, HEAD, OPTIONS');
    const post = await h.call(path, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
    expect(h.sb.requests).toHaveLength(0);
  });

  it.each([false, true])('places the start link first in the catalog introduction (mobile=%s)', (mobile) => {
    const doc = new DOMParser().parseFromString(catalogIntroduction(mobile).value, 'text/html');
    const link = doc.querySelector('.sidebar-nav a');
    expect(link?.getAttribute('href')).toBe('/agents');
    expect(link?.textContent).toBe('For agents: start here');
    expect(doc.querySelector('h2')?.textContent).toBe('A research catalog for AI agents');
  });
});
