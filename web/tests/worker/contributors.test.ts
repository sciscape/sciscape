// @vitest-environment jsdom
import { assert, describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ORIGIN } from '../helpers.ts';

const contributors = [
  { account: { type: 'domain', id: 'lab.example.org' }, name: 'Ada & Team' },
  { account: { type: 'github', id: 'researcher' }, name: 'Ada & Team' },
  { account: { type: 'huggingface', id: 'ResearchLab' }, name: null },
];

function setup() {
  const h = new Harness();
  h.sb.rpc.catalog_contributors = () => ({ body: contributors });
  h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
  return h;
}

describe('catalog contributors', () => {
  it('lists distinct account profiles beneath the journal and links to exact all-time account searches', async () => {
    const h = setup();
    const doc = new DOMParser().parseFromString(await (await h.call('/?q=unrelated&range=24h')).text(), 'text/html');
    const sidebar = doc.querySelector('.about-sidebar');
    assert(sidebar);
    const section = sidebar.querySelector('.contributors');
    assert(section);
    expect(sidebar.lastElementChild).toBe(section);
    expect(section.querySelectorAll('li')).toHaveLength(3);
    expect(section.textContent).toContain('Ada & Team');
    for (const href of ['https://lab.example.org/', 'https://github.com/researcher', 'https://huggingface.co/ResearchLab']) {
      expect(section.querySelector(`a[href="${href}"]`)).not.toBeNull();
    }
    const links = section.querySelectorAll<HTMLAnchorElement>('.contributor-publications');
    for (const [i, link] of Array.from(links).entries()) {
      const url = new URL(link.getAttribute('href') ?? '', ORIGIN);
      expect([...url.searchParams]).toEqual([['account', `${contributors[i]?.account.type}:${contributors[i]?.account.id}`]]);
    }
    await h.call(links[1]?.getAttribute('href') ?? '');
    const search = JSON.parse(h.sb.rpcCalls('search_catalog').at(-1)?.body ?? '{}').p;
    expect(search.account).toBe('github:researcher');
    expect(search.papers_only).toBe(true);
    expect(search.since).toBeUndefined();
    expect(h.sb.rpcCalls('catalog_contributors')).toHaveLength(1);
  });

  it('keeps every contributor accessible and escapes declared names', async () => {
    const h = setup();
    h.sb.rpc.catalog_contributors = () => ({
      body: Array.from({ length: 12 }, (_, i) => ({
        account: { type: 'github', id: `publisher-${i}` },
        name: '<img src=x onerror=alert(1)>',
      })),
    });
    const doc = new DOMParser().parseFromString(await (await h.call('/')).text(), 'text/html');
    const section = doc.querySelector('.about-sidebar .contributors');
    assert(section);
    expect(section.querySelectorAll(':scope > ul > li')).toHaveLength(5);
    expect(section.querySelectorAll('li')).toHaveLength(12);
    expect(section.querySelector('details summary')?.textContent).toBe('All 12 contributors');
    expect(section.querySelector('img')).toBeNull();
    expect(doc.querySelector('.contributors-mobile')?.hasAttribute('open')).toBe(false);
  });

  it.each([{ status: 503 }, { body: null }, { body: [{ account: { type: 'domain', id: 'javascript:bad' }, name: 'Bad' }] }])(
    'preserves the feed and retries a failed or malformed directory (%j)',
    async (reply) => {
      const h = setup();
      h.sb.rpc.catalog_contributors = () => reply;
      const res = await h.call('/');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(await res.text()).toContain('Contributors are temporarily unavailable.');
      h.sb.rpc.catalog_contributors = () => ({ body: contributors });
      const recovered = await h.call('/');
      expect(await recovered.text()).toContain('Ada &amp; Team');
      expect(h.sb.rpcCalls('catalog_contributors')).toHaveLength(2);
    },
  );
});
