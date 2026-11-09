import { describe, expect, it } from 'vitest';
import { handle } from '../../src/index.ts';
import { Harness } from '../helpers.ts';

describe('canonical production hostname', () => {
  it.each([
    ['https://www.sciscape.io/', 'GET', 'https://sciscape.io/'],
    ['http://www.sciscape.io/reader?id=a%2Fb&x=1&x=2', 'GET', 'https://sciscape.io/reader?id=a%2Fb&x=1&x=2'],
    ['https://www.sciscape.io/assets/style.css?v=abc', 'HEAD', 'https://sciscape.io/assets/style.css?v=abc'],
    ['https://www.sciscape.io/api/submit/publication', 'POST', 'https://sciscape.io/api/submit/publication'],
    ['https://www.sciscape.io//example.com/%2F?q=%26', 'GET', 'https://sciscape.io//example.com/%2F?q=%26'],
  ])('redirects %s (%s) without contacting the backend', async (source, method, target) => {
    const h = new Harness();
    const response = await handle(new Request(source, { method }), {}, { waitUntil: () => {} }, h.deps());
    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe(target);
    expect(await response.text()).toBe('');
    expect(h.sb.requests).toHaveLength(0);
  });

  it.each(['https://sciscape.io', 'https://test.sciscape.io', 'http://localhost:8787'])(
    'continues routing on %s without a redirect loop',
    async (origin) => {
      const h = new Harness();
      const response = await handle(new Request(`${origin}/api/version`), h.env, { waitUntil: () => {} }, h.deps());
      expect(response.status).toBe(200);
      expect(response.headers.has('Location')).toBe(false);
    },
  );

  it('still serves canonical static assets through the asset binding', async () => {
    const h = new Harness();
    h.env.ASSETS = { fetch: async () => new Response('body {}', { headers: { 'Content-Type': 'text/css' } }) };
    const response = await handle(new Request('https://sciscape.io/assets/style.css'), h.env, { waitUntil: () => {} }, h.deps());
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/css');
    expect(await response.text()).toBe('body {}');
  });
});
