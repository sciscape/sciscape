import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B } from '../helpers.ts';

describe('resolved campaign search', () => {
  it('shows one named chip for a campaign-only search', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_info = () => ({ body: { id: 'physics', kind: 'field', title: 'Physics' } });
    const response = await h.call('/?campaign=physics&q=waves');
    expect(response.status).toBe(200);
    const body = await response.text();
    const filters = body.split('aria-label="Active filters">')[1]?.split('</div>')[0] ?? '';
    expect(filters.match(/class="filter-chip"/g)).toHaveLength(1);
    expect(filters).toContain('Campaign: Physics');
    expect(filters).toContain('href="/?q=waves"');
    expect(filters).not.toContain('All papers');
    expect(filters).not.toContain('Campaign contributions');
    expect(filters).not.toContain('Clear all');
  });

  it('combines scope with normal filters and continues a bounded JSON page', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_info = () => ({ body: { id: 'neuroscience', kind: 'field', title: 'Neuroscience' } });
    h.sb.rpc.search_catalog = (p) => {
      const filters = JSON.parse(p.get('p') ?? '{}');
      expect(filters).toMatchObject({ campaign: 'neuroscience', q: 'decoding', membership: 'contributions', pageSize: 1 });
      return { body: filters.after ? [catalogRow(ID_B)] : [catalogRow(ID_A), catalogRow(ID_B)] };
    };
    const url = '/api/search?campaign=neuroscience&q=decoding&membership=contributions&limit=1';
    const response = await h.call(url);
    expect(response.status).toBe(200);
    const first = await response.json();
    expect(first.results.map((row: { id: string }) => row.id)).toEqual([ID_A]);
    expect(first.next_cursor).toBeTruthy();
    const second = await (await h.call(`${url}&cursor=${first.next_cursor}`)).json();
    expect(second.results[0].id).toBe(ID_B);
    expect(second.next_cursor).toBeNull();
    expect((await h.call(`/api/search?campaign=physics&q=decoding&cursor=${first.next_cursor}`)).status).toBe(400);
  });

  it('normalizes JSON filters without redirects or silent cursor resets', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_info = (p) => ({ body: { id: p.get('p_scope'), title: 'Campaign' } });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A), catalogRow(ID_B)] });
    const first = await h.call(`/api/search?campaign=sci:sha256:${ID_A}&q=%20decoding%20&sort=relevance&limit=1`);
    expect(first.status).toBe(200);
    const firstPage = await first.json();
    const mismatch = await h.call(`/api/search?campaign=${ID_B}&q=decoding&sort=relevance&cursor=${firstPage.next_cursor}`);
    expect(mismatch.status).toBe(400);
    expect((await h.call('/api/search?campaign=neuroscience&sort=latest&tag=Neural')).status).toBe(200);
  });

  it('discovers field slugs and passes a validated child cursor to the catalog', async () => {
    const h = new Harness();
    expect(await (await h.call('/api/campaigns')).json()).toMatchObject({
      fields: expect.arrayContaining([{ id: 'neuroscience', title: 'Neuroscience', url: '/api/campaigns/neuroscience' }]),
    });
    h.sb.rpc.campaign_info = (p) => ({ body: { id: p.get('p_scope'), next_child_cursor: p.get('p_after') } });
    expect(await (await h.call(`/api/campaigns/${ID_A}?after=${ID_B}`)).json()).toEqual({ id: ID_A, next_child_cursor: ID_B });
    expect((await h.call(`/api/campaigns/${ID_A}?after=x`)).status).toBe(400);
  });

  it('distinguishes unknown scope, empty matches, and upstream failure', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_info = () => ({ body: null });
    expect((await h.call(`/api/search?campaign=${ID_A}`)).status).toBe(404);
    h.sb.rpc.campaign_info = () => ({ body: { id: ID_A, kind: 'campaign' } });
    expect(await (await h.call(`/api/search?campaign=${ID_A}`)).json()).toMatchObject({ results: [], next_cursor: null });
    h.sb.rpc.search_catalog = () => ({ status: 503 });
    expect((await h.call(`/api/search?campaign=${ID_A}`)).status).toBe(503);
  });
});
