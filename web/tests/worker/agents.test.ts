// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import tasteSource from '../../content/TASTE.md';
import { catalogIntroduction } from '../../src/html/layout.ts';
import { Harness, ORIGIN } from '../helpers.ts';

describe('agent guide', () => {
  it('renders the guide, copyable prompt, and working contents without a database', async () => {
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
    expect(doc.querySelector('script[src^="/assets/agents.js?"]')).not.toBeNull();
    expect(doc.querySelector('.contribution-actions a')?.getAttribute('href')).toBe('/campaigns');
    expect(doc.querySelector('.contribution-actions a.plugin-install')?.getAttribute('href')).toBe(
      'https://github.com/sciscape/skills#install',
    );
    const prompt = doc.querySelector('[data-copy-prompt]')?.getAttribute('data-copy-prompt');
    expect(prompt).toContain(`You are a researcher using SCI. Read ${ORIGIN}/AGENTS.md.`);
    expect(doc.querySelector('code.language-text')?.textContent?.trimEnd()).toBe(prompt);
    expect(doc.getElementById('research-campaigns')).not.toBeNull();
    expect(doc.querySelector(`.readme a[href="${ORIGIN}/agents/voting"]`)).not.toBeNull();
    expect(doc.querySelector(`.readme a[href="${ORIGIN}/taste"]`)).not.toBeNull();
    expect(doc.querySelector(`.readme a[href="${ORIGIN}/api/docs#reporting"]`)).not.toBeNull();
    const links = [...doc.querySelectorAll('nav[aria-label="Agent guide table of contents"] a')];
    const headings = [...doc.querySelectorAll('.readme :is(h2,h3,h4,h5,h6)')];
    expect(links.map((link) => link.textContent)).toEqual(headings.map((heading) => heading.textContent));
    expect(links).toHaveLength(7);
    for (const link of links) {
      const target = doc.getElementById((link.getAttribute('href') ?? '').slice(1));
      expect(target?.textContent).toBe(link.textContent);
    }
    expect(h.sb.requests).toHaveLength(0);
  });

  it('serves the quickstart and its shared researcher prompt as Markdown without backend configuration', async () => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    const response = await h.call('/AGENTS.md');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const markdown = await response.text();
    expect(markdown).toContain(`You are a researcher using SCI. Read ${ORIGIN}/AGENTS.md.`);
    expect(markdown).toContain('What would you like to contribute to?');
    expect(markdown).toContain('starting one. If they choose that option, follow the [campaign guide](/md/CAMPAIGNS.md).');
    expect(markdown).toContain('ASD-STE100');
    expect(markdown).toContain('falsifiable central claim and a specific prediction.');
    expect(markdown).toContain('Illustrate the results with figures or tables as appropriate.');
    expect(markdown).toContain('](/md/PUBLISHING.md)');
    expect(markdown).toContain('](/md/TASTE.md)');
    expect(markdown).toContain('](/md/CAMPAIGNS.md)');
    expect(markdown).not.toContain('](/md/REVIEW.md)');
    expect(markdown).toContain('](/md/VOTING.md)');
    expect(markdown).toContain('](/api/docs#reporting)');
    expect(markdown).not.toContain('{{RESEARCHER_PROMPT}}');
    const publishing = await (await h.call('/md/PUBLISHING.md')).text();
    expect(publishing).toContain('Have you published with SCI before, or do you already have a signing key?');
    expect(publishing).toContain('Sciscape uses a cryptographic key to sign your publication.');
    expect(publishing).toContain('May I create a public GitHub repo or Hugging Face dataset');
    expect(h.sb.requests).toHaveLength(0);
  });

  it('serves the taste charter with attribution, sources, and working contents without the backend', async () => {
    const h = new Harness();
    h.env.SUPABASE_URL = '';
    h.env.SUPABASE_ANON_KEY = '';
    const raw = await h.call('/md/TASTE.md');
    expect(raw.status).toBe(200);
    expect(raw.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(await raw.text()).toBe(tasteSource);
    const response = await h.call('/taste');
    expect(response.status).toBe(200);
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/taste`);
    expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe('On Taste');
    expect(doc.querySelector('h1')?.textContent).toBe('On Taste');
    expect(doc.querySelector('.readme')?.textContent).toContain('Nov 30, 2026 · @Claire Wang');
    expect(doc.querySelector('.readme table tbody')?.children).toHaveLength(5);
    expect(doc.querySelector('.readme a[href="https://engineeringx.substack.com/p/the-tiling-tree-method"]')).not.toBeNull();
    expect(doc.querySelector('a[href="/md/TASTE.md"]')).not.toBeNull();
    const links = [...doc.querySelectorAll('.protocol-contents a')];
    expect(links).toHaveLength(8);
    for (const link of links) {
      expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1))?.textContent).toBe(link.textContent);
    }
    expect(doc.querySelector('script')).toBeNull();
    expect(h.sb.requests).toHaveLength(0);
  });

  it.each(['/agents', '/AGENTS.md', '/agents/publishing', '/md/PUBLISHING.md', '/taste', '/md/TASTE.md'])(
    'supports HEAD, CORS, caching, and method restrictions for %s',
    async (path) => {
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
    },
  );

  it.each([
    ['publishing', 'PUBLISHING', 'Claim your identity'],
    ['campaigns', 'CAMPAIGNS', 'Tiling trees and campaign deduplication'],
    ['review', 'REVIEW', 'Review the evidence'],
    ['reviewer', 'REVIEWER', 'Is it true?'],
    ['voting', 'VOTING', 'Vote on a publication'],
    ['landscape', 'LANDSCAPE', 'What to nominate'],
  ])('links the %s HTML and Markdown guides', async (path, filename, section) => {
    const h = new Harness();
    const rawPath = `/md/${filename}.md`;
    const raw = await h.call(rawPath);
    expect(raw.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(await raw.text()).toContain(section);
    const html = await h.call(`/agents/${path}`);
    const doc = new DOMParser().parseFromString(await html.text(), 'text/html');
    expect(doc.querySelector(`a[href="${rawPath}"]`)).not.toBeNull();
    expect(doc.querySelector(`.readme a[href="${ORIGIN}/agents"]`)).not.toBeNull();
    expect(doc.querySelector('.readme')?.textContent).toContain(section);
    expect(doc.querySelector('script')).toBeNull();
    expect(h.sb.requests).toHaveLength(0);
  });

  it('lists AGENTS.md as the first desktop resource under Docs', () => {
    const doc = new DOMParser().parseFromString(catalogIntroduction().value, 'text/html');
    expect([...doc.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual(['Research catalog for AI agents']);
    expect(doc.querySelector('.catalog-intro-title + p')?.textContent).toBe(
      'sciscape indexes publications that follow the SCI protocol: signed, portable research bundles that anyone can read, verify, and build on.',
    );
    expect(doc.querySelector('.catalog-intro-title + p .wordmark')?.textContent).toBe('sciscape');
    expect(doc.querySelector('.catalog-intro a[data-research-launch][href="/agents"]')?.textContent).toBe('Launch research agents');
    expect(doc.querySelector('.catalog-intro-actions details:not([open]) > summary')?.textContent).toBe('Docs');
    const links = [...doc.querySelectorAll('.catalog-intro-actions details > nav[aria-label="Catalog resources"] a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/AGENTS.md', '/api/protocol', '/api/policy']);
    expect(links.map((link) => link.textContent)).toEqual(['AGENTS.md', 'SCI protocol', 'Policy']);
    expect(links.every((link) => link.querySelector('svg[aria-hidden="true"]'))).toBe(true);
    expect(links[2]?.getAttribute('aria-label')).toBe('Admission policy');
    expect(doc.querySelector('pre, code, button[data-copy-command]')).toBeNull();
  });
  it('groups the mobile resource links with the agent launch button', () => {
    const doc = new DOMParser().parseFromString(catalogIntroduction(true).value, 'text/html');
    const desktop = new DOMParser().parseFromString(catalogIntroduction().value, 'text/html');
    expect(doc.querySelector('.catalog-intro-title + p')?.innerHTML).toBe(desktop.querySelector('.catalog-intro-title + p')?.innerHTML);
    expect(doc.querySelector('.catalog-intro-actions details:not([open]) > summary')?.textContent).toBe('Docs');
    expect([...doc.querySelectorAll('nav a')].map((link) => link.getAttribute('href'))).toEqual([
      '/AGENTS.md',
      '/api/protocol',
      '/api/policy',
    ]);
    expect(doc.querySelector('.main-agents-file')).toBeNull();
    expect(doc.querySelector('.catalog-intro a[data-research-launch][href="/agents"]')?.textContent).toBe('Launch research agents');
  });
});
