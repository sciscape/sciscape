import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A } from '../helpers.ts';

const path = `/api/campaigns/${ID_A}/preview`;
const campaign = catalogRow(ID_A, { categories: [{ scheme: 'sciscape', code: 'campaign' }] });
describe('campaign paper previews', () => {
  it('returns a bounded, uncached list from the direct paper query', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = (p) => {
      expect(p.get('p_kind')).toBe('papers');
      expect(p.get('p_targets')).toBe(`{sci:sha256:${ID_A}}`);
      expect(p.get('p_limit')).toBe('6');
      return { body: Array.from({ length: 6 }, (_, i) => catalogRow(String(i).repeat(64), { abstract: 'x'.repeat(600) })) };
    };
    const res = await h.call(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as { papers: { abstract: string }[]; has_more: boolean };
    expect(body.papers).toHaveLength(5);
    expect(body.papers[0]?.abstract).toHaveLength(480);
    expect(body.has_more).toBe(true);
    expect(await (await h.call(path, { method: 'HEAD' })).text()).toBe('');
  });

  it.each([[], [catalogRow(ID_A)], [{ ...campaign, revoked: true }]])(
    'does not preview missing, ordinary, or revoked campaigns: %j',
    async (...rows) => {
      const h = new Harness();
      h.sb.catalog.publications = () => ({ body: rows });
      expect((await h.call(path)).status).toBe(404);
      expect(h.sb.rpcCalls('campaign_catalog')).toHaveLength(0);
    },
  );

  it('rejects mutations and malformed identifiers before making catalog requests', async () => {
    const h = new Harness();
    expect((await h.call(path, { method: 'POST' })).status).toBe(405);
    expect((await h.call('/api/campaigns/invalid/preview')).status).toBe(400);
    expect((await h.call(path, { method: 'OPTIONS' })).status).toBe(204);
    expect(h.sb.requests).toHaveLength(0);
  });

  it('does not disguise a failed citation query as an empty list', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = () => ({ status: 503 });
    expect((await h.call(path)).status).toBe(503);
  });
});
