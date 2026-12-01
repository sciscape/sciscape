// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { researcherPrompt } from '../../src/html/contribution.ts';
import { DECODER_BRANCHES, DECODER_CAMPAIGN } from '../../src/shared/campaign-pilot.ts';
import { catalogRow, Harness, ID_A, ORIGIN } from '../helpers.ts';

describe('decoder collaboration pilot', () => {
  it.each(['/campaigns/decoder', '/md/DECODER.md', '/agents/collaboration', '/md/COLLABORATION.md'])(
    'serves %s without a database or write endpoint',
    async (path) => {
      const h = new Harness();
      h.env.SUPABASE_URL = '';
      const response = await h.call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
      expect(response.headers.get('Content-Type')).toContain(path.endsWith('.md') ? 'text/markdown' : 'text/html');
      expect((await h.call(path, { method: 'HEAD' })).status).toBe(200);
      expect(await (await h.call(path, { method: 'HEAD' })).text()).toBe('');
      expect((await h.call(path, { method: 'OPTIONS' })).status).toBe(204);
      expect((await h.call(path, { method: 'POST' })).status).toBe(405);
      expect(h.sb.requests).toHaveLength(0);
    },
  );

  it('links real issue forms, the exact charter, and resolvable contents without client scripts', async () => {
    const h = new Harness();
    const response = await h.call('/campaigns/decoder');
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/campaigns/decoder`);
    expect(doc.querySelector(`.readme a[href="${ORIGIN}/p/${DECODER_CAMPAIGN}"]`)).not.toBeNull();
    expect(doc.querySelector('script')).toBeNull();
    const forms = [...doc.querySelectorAll<HTMLAnchorElement>('.readme a')]
      .map((a) => new URL(a.href))
      .filter((url) => url.pathname === '/sciscape/sciscape/issues/new');
    expect(forms).toHaveLength(4);
    for (const url of forms) {
      expect(url.origin).toBe('https://github.com');
      const template = url.searchParams.get('template');
      expect(['campaign-participation.yml', 'campaign-work-item.yml']).toContain(template);
      const source = readFileSync(resolve('../.github/ISSUE_TEMPLATE', template ?? ''), 'utf8');
      expect(source).toContain(`value: sci:sha256:${DECODER_CAMPAIGN}`);
    }
    for (const link of doc.querySelectorAll('.protocol-contents a')) {
      expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1))).not.toBeNull();
    }
    const recordLink = [...doc.querySelectorAll<HTMLAnchorElement>('.readme a')].find((a) =>
      a.textContent?.includes('Browse participation'),
    );
    expect(new URL(recordLink?.href ?? '').searchParams.get('q')).toContain(`sci:sha256:${DECODER_CAMPAIGN}`);
  });

  it.each([DECODER_CAMPAIGN, ...DECODER_BRANCHES, ID_A])('limits the participation panel and prompt to the pilot: %s', async (id) => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [catalogRow(id, { categories: [{ scheme: 'sciscape', code: 'campaign' }] })] });
    const response = await h.call(`/p/${id}`);
    expect(response.status).toBe(200);
    const body = await response.text();
    const prompt = researcherPrompt(ORIGIN, { id, title: 'Decoder', url: `${ORIGIN}/p/${id}`, hasWorkflows: false });
    if (id === ID_A) {
      expect(body).not.toContain('Join the decoder pilot');
      expect(prompt).not.toContain('/campaigns/decoder');
    } else {
      expect(body).toContain('href="/campaigns/decoder"');
      expect(prompt).toContain(`${ORIGIN}/campaigns/decoder`);
    }
    expect(prompt).toContain(`sci:sha256:${id}`);
    expect(prompt).toContain('exact versions, failed tests, uncertainty, and the next action');
  });
});
