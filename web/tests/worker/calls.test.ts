// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callSections, deferredCalls } from '../../src/content/calls.ts';
import { Harness, ORIGIN } from '../helpers.ts';

describe('open questions', () => {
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

  it('offers navigable questions, progressive evidence and a prefilled contribution route without scripts', async () => {
    const h = new Harness();
    const response = await h.call('/calls');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/calls`);
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    expect(doc.querySelector('h1')?.textContent).toBe('Calls for data');
    expect(doc.querySelectorAll('.research-call')).toHaveLength(9);
    expect([...doc.querySelectorAll('.calls-section')].map((section) => section.id)).toEqual(['data', 'experiments', 'analysis']);
    expect(doc.querySelector('.research-call')?.id).toBe('eeg');
    expect(doc.querySelector('.calls-intro-actions a')?.getAttribute('href')).toBe('#data');
    expect(doc.querySelectorAll('.call-evidence:not([open])')).toHaveLength(9);
    expect(doc.querySelector('script, form')).toBeNull();
    for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      expect(doc.getElementById(link.getAttribute('href')?.slice(1) ?? '')).not.toBeNull();
    }
    for (const call of callSections.flatMap((section) => section.items)) {
      const article = doc.getElementById(call.id);
      expect(article?.querySelector('.call-finding')?.closest('details')).toBeNull();
      expect(article?.querySelector('.call-sources')?.closest('details')).toBeNull();
      expect(article?.querySelector('.call-finding')?.textContent).toContain(call.finding);
      expect(article?.querySelector('.call-first')?.textContent).toContain(call.reply);
      expect(article?.querySelector('.call-respond')?.textContent).toBe(call.action);
      expect([...(article?.children ?? [])].findIndex((node) => node.classList.contains('call-contribution'))).toBeLessThan(
        [...(article?.children ?? [])].findIndex((node) => node.classList.contains('call-story')),
      );
      const url = new URL(article?.querySelector('.call-respond')?.getAttribute('href') ?? '');
      expect(url.origin + url.pathname).toBe('https://github.com/sciscape/sciscape/issues/new');
      expect(url.searchParams.get('template')).toBe('data-availability.yml');
      expect(url.searchParams.get('request')).toBe(call.title);
      expect(url.searchParams.get('title')).toBe(`[Data availability] ${call.title}`);
    }
    expect(readFileSync(resolve('../.github/ISSUE_TEMPLATE/data-availability.yml'), 'utf8')).toContain('do not attach patient records');
    expect(doc.querySelector('.site-nav a[aria-current="page"]')?.getAttribute('href')).toBe('/calls');
    expect(await (await h.call('/campaigns')).text()).toContain('href="/calls">Calls for data and contributions');
  });

  it('keeps the agent brief complete and source links well formed', async () => {
    const h = new Harness();
    const markdown = await (await h.call('/md/CALLS.md')).text();
    expect(markdown.indexOf('## Calls for data')).toBeLessThan(markdown.indexOf('## Compute and analysis'));
    const calls = callSections.flatMap((section) => section.items);
    expect(new Set(calls.map((call) => call.id)).size).toBe(calls.length);
    for (const call of calls) {
      for (const text of [
        call.title,
        call.who,
        call.reply,
        call.action,
        call.first,
        call.finding,
        call.rationale,
        call.deliver,
        call.boundary,
        ...call.needs,
      ]) {
        expect(markdown).toContain(text);
      }
    }
    const comparison = calls.find((call) => call.id === 'mri-masking')?.comparison;
    expect(comparison).toBeDefined();
    for (const path of comparison?.paths ?? []) expect(markdown).toContain(path.steps.join(' → '));
    const sources = [...calls.flatMap((call) => call.sources), ...deferredCalls];
    for (const source of sources) {
      expect(markdown).toContain(source.url);
      if (source.url.startsWith('https://sciscape.io/p/')) expect(source.url).toMatch(/\/p\/[a-f0-9]{64}$/);
    }
    expect(markdown).toContain('not an exhaustive catalog audit');
  });
});
