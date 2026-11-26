import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B } from '../helpers.ts';

const categories = [{ scheme: 'sci-campaign', code: 'charter' }];
const charter = catalogRow(ID_A, { title: 'Open gait research', categories });
const target = `sci:sha256:${ID_A}`;

describe('campaign charters', () => {
  it('lists a newly admitted charter at its publication URL and features it from the tenth distinct paper', async () => {
    const h = new Harness();
    let count = 0;
    h.sb.rpc.search_catalog = () => ({ body: [] });
    h.sb.catalog.publications = (p) => {
      expect(p.get('categories')).toBe(`cs.${JSON.stringify(categories)}`);
      expect(p.get('revoked')).toBe('eq.false');
      const threshold = p.get('citing_publications');
      if (threshold) expect(threshold).toBe('gte.10');
      return { body: threshold && count < 10 ? [] : [{ ...charter, citing_publications: count }] };
    };
    const directory = await (await h.call('/campaigns')).text();
    expect(directory).toContain(`href="/p/${ID_A}"`);
    expect(directory).toContain('0 citing papers');
    count = 9;
    expect(await (await h.call('/')).text()).not.toContain('Open gait research');
    count = 10;
    h.cache.store.clear();
    const homepage = await (await h.call('/')).text();
    expect(homepage).toContain('Open gait research');
    expect(homepage).toContain('10 citing papers');
  });

  it('renders the signed charter and exact citation target, including when there are zero papers', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => ({ body: p.has('mentions.target_key') ? [] : [charter] });
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`data-copy-citation="${target}"`);
    expect(body).toContain('No public papers cite this charter yet.');
    expect(body).toContain('id="reader-app"');
    expect(body).toContain(`rel="canonical" href="https://sciscape.test/p/${ID_A}"`);
  });

  it('pages through distinct citing publications in admission order at the charter URL', async () => {
    const h = new Harness();
    const papers = Array.from({ length: 51 }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => {
      if (p.get('id') === `eq.${ID_A}`) return { body: [charter] };
      expect(p.get('mentions.target_key')).toBe(`eq.${target}`);
      expect(p.get('select')).toContain('mentions:citations!inner()');
      expect(p.get('order')).toBe('accepted_at.desc,id.desc');
      expect(p.get('limit')).toBe('51');
      if (p.has('or')) {
        expect(p.get('or')).toContain(`id.lt.${papers[49]?.id}`);
        return { body: [catalogRow(ID_B, { title: 'An older paper' })] };
      }
      return { body: papers };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const continuation = /href="([^"]+\?papers_cursor=[^"]+)"/.exec(body)?.[1];
    expect(continuation).toBeTruthy();
    const res = await h.call(continuation ?? '/');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await res.text()).toContain('An older paper');
  });

  it('keeps revoked and unmarked documents in the ordinary publication view', async () => {
    for (const row of [
      { ...charter, revoked: true },
      { ...charter, categories: [{ scheme: 'other', code: 'charter' }] },
    ]) {
      const h = new Harness();
      h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
      h.sb.catalog.publications = () => ({ body: [row] });
      const body = await (await h.call(`/p/${ID_A}`)).text();
      expect(body).toContain('<h2>Cited by</h2>');
      expect(body).not.toContain('data-copy-citation');
    }
  });
});
