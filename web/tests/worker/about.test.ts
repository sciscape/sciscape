// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Harness, ORIGIN } from '../helpers.ts';

describe('About page', () => {
  it('serves a navigable public overview even when the catalog is unavailable', async () => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    h.env.SUPABASE_ANON_KEY = '';
    const response = await h.call('/about');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/about`);
    expect(doc.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(`${ORIGIN}/about`);
    expect(doc.querySelector('meta[name="robots"]')).toBeNull();
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    expect(doc.querySelector('script')).toBeNull();
    for (const link of doc.querySelectorAll('a[href^="#"]')) {
      expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1))).not.toBeNull();
    }
    for (const link of doc.querySelectorAll('#content a[href^="/"]')) {
      // These entry points also work without catalog backend configuration.
      if (link.getAttribute('href') === '/') continue;
      expect((await h.call(link.getAttribute('href') ?? '')).status).toBe(200);
    }
    expect(h.sb.requests).toHaveLength(0);
  });

  it('supports HEAD and rejects writes without contacting the backend', async () => {
    const h = new Harness();
    const head = await h.call('/about', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect(head.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    const post = await h.call('/about', { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('Allow')).toBe('GET, HEAD');
    expect(h.sb.requests).toHaveLength(0);
  });

  it('keeps the publication feed at the root with an About entry on desktop and mobile', async () => {
    const h = new Harness();
    const response = await h.call('/');
    expect(response.status).toBe(200);
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.body.dataset.page).toBe('feed');
    expect(doc.querySelector('#publications')).not.toBeNull();
    for (const selector of ['.about-sidebar .catalog-intro', '.catalog-intro-mobile']) {
      expect(doc.querySelector(`${selector} > a:first-child`)?.getAttribute('href')).toBe('/about');
    }
  });
});
