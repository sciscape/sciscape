// @vitest-environment jsdom
import { assert, describe, expect, it } from 'vitest';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ORIGIN } from '../helpers.ts';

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
  it('follows snapshot refreshes and withdrawals even when other catalog versions stay the same', async () => {
    const h = setup();
    let snapshotAt = '2026-11-07T11:55:00Z';
    let snapshotAvailable = true;
    h.sb.rpc.cache_versions = () => ({
      body: { ...DEFAULT_VERSIONS, contributors_snapshot_at: snapshotAt, contributors_snapshot_available: snapshotAvailable },
    });
    expect(await (await h.call('/')).text()).toContain('ResearchLab');
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');

    // The refresh can complete between the version read and the snapshot read.
    snapshotAvailable = false;
    h.sb.rpc.catalog_contributors = () => ({ body: contributors.slice(0, 2) });
    expect(await (await h.call('/')).text()).toContain('class="contributors-count">2</span>');

    // A later withdrawal must not serve the result cached during that race.
    snapshotAt = '2026-11-07T12:00:00Z';
    h.sb.rpc.catalog_contributors = () => ({ body: null });
    const withdrawn = await h.call('/');
    expect(withdrawn.headers.get('Cache-Control')).toBe('no-store');
    expect(await withdrawn.text()).toContain('Contributors are temporarily unavailable.');

    snapshotAt = '2026-11-07T12:01:00Z';
    snapshotAvailable = true;
    h.sb.rpc.catalog_contributors = () => ({ body: contributors.slice(0, 1) });
    const refreshed = await h.call('/');
    expect(await refreshed.text()).toContain('class="contributors-count">1</span>');
    expect(h.sb.rpcCalls('catalog_contributors')).toHaveLength(4);
  });

  it('lists distinct account profiles beneath the journal and links to exact all-time account searches', async () => {
    const h = setup();
    const doc = new DOMParser().parseFromString(await (await h.call('/?q=unrelated&range=24h')).text(), 'text/html');
    const sidebar = doc.querySelector('.about-sidebar');
    assert(sidebar);
    const section = sidebar.querySelector('.contributors');
    assert(section);
    expect(sidebar.lastElementChild).toBe(section);
    expect(section.querySelector('h2')?.textContent).toBe('Contributors 3');
    expect(section.querySelectorAll('li')).toHaveLength(3);
    expect(section.textContent).toContain('Ada & Team');
    for (const href of ['https://lab.example.org/', 'https://github.com/researcher', 'https://huggingface.co/ResearchLab']) {
      expect(section.querySelector(`a[href="${href}"]`)).not.toBeNull();
    }
    const links = section.querySelectorAll<HTMLAnchorElement>('.contributor-name');
    expect(Array.from(links, (link) => link.textContent)).toEqual(['Ada & Team', 'Ada & Team', 'ResearchLab']);
    expect(section.querySelector('.contributor-profile')?.textContent).toBe('(lab.example.org)');
    expect(section.querySelector('.contributor-profile-icon a')?.getAttribute('aria-label')).toBe('Hugging Face profile: ResearchLab');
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
    expect(section.querySelectorAll(':scope > ul > li')).toHaveLength(12);
    expect(section.querySelectorAll('li')).toHaveLength(12);
    expect(section.querySelector('h2 .contributors-count')?.textContent).toBe('12');
    expect(section.querySelector('details')).toBeNull();
    expect(section.querySelector('img')).toBeNull();
    expect(doc.querySelector('.contributors-mobile')?.tagName).toBe('SECTION');
    expect(doc.querySelector('.contributors-mobile details')).toBeNull();
    expect(doc.querySelector('.contributors-mobile > h2')?.textContent).toBe('Contributors 12');
    expect(doc.querySelectorAll('.contributors-mobile > ul > li')).toHaveLength(12);
  });

  it.each([{ status: 503 }, { body: null }, { body: [{ account: { type: 'domain', id: 'javascript:bad' }, name: 'Bad' }] }])(
    'preserves the feed and retries a failed or malformed directory (%j)',
    async (reply) => {
      const h = setup();
      h.sb.rpc.catalog_contributors = () => reply;
      const res = await h.call('/');
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = await res.text();
      expect(body).toContain('Contributors are temporarily unavailable.');
      expect(body).not.toContain('class="contributors-count"');
      h.sb.rpc.catalog_contributors = () => ({ body: contributors });
      const recovered = await h.call('/');
      expect(await recovered.text()).toContain('Ada &amp; Team');
      expect(h.sb.rpcCalls('catalog_contributors')).toHaveLength(2);
    },
  );
});
