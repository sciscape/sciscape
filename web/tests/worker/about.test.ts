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
    expect(doc.querySelector('script[src^="/assets/agents.js?"]')).not.toBeNull();
    expect(doc.querySelector('header a[href="/about"]')?.getAttribute('aria-current')).toBe('page');
    expect(doc.querySelector('.about-actions a[data-research-launch][href="/agents"]')?.textContent).toBe('Launch research agents');
    expect(doc.querySelector('#research-launch h2')?.textContent).toBe('Launch research agents');
    expect(doc.querySelector('#research-launch form[method="dialog"] button')?.getAttribute('aria-label')).toBe('Close');
    const prompt = doc.querySelector('#research-launch pre.research-launch-box');
    expect(prompt?.textContent).toContain(`You are a researcher using SCI. Read ${ORIGIN}/AGENTS.md.`);
    expect(doc.querySelector('.about-actions a[href="/campaigns"]')).not.toBeNull();
    expect(doc.querySelector('#support a[href="mailto:hi@sciscape.io"]')).not.toBeNull();
    const diagrams = doc.querySelectorAll('figure.about-diagram');
    expect(diagrams).toHaveLength(3);
    for (const diagram of diagrams) {
      expect(diagram.getAttribute('aria-labelledby')).toBe(diagram.querySelector('figcaption')?.id);
      expect(diagram.querySelector('svg:not([aria-hidden="true"])')).toBeNull();
    }
    for (const link of doc.querySelectorAll('a[href^="#"]')) {
      expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1))).not.toBeNull();
    }
    for (const link of doc.querySelectorAll('#content a[href^="/"]')) {
      // These entry points also work without catalog backend configuration.
      const [path = '', fragment] = (link.getAttribute('href') ?? '').split('#');
      if (path === '/' || path === '/campaigns') continue;
      const target = await h.call(path);
      expect(target.status).toBe(200);
      if (fragment) {
        const targetDoc = new DOMParser().parseFromString(await target.text(), 'text/html');
        expect(targetDoc.getElementById(fragment)).not.toBeNull();
      }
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
    const aboutLink = doc.querySelector('header .header-about');
    expect(aboutLink?.getAttribute('href')).toBe('/about');
    expect(aboutLink?.getAttribute('aria-current')).toBeNull();
    expect(doc.querySelectorAll('header a[href="/about"]')).toHaveLength(1);
    expect(doc.querySelector('.site-menu a[href="/about"]')?.textContent).toBe('How it works');
  });
});
