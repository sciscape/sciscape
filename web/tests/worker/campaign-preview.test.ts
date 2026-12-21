import { describe, expect, it } from 'vitest';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A } from '../helpers.ts';

const path = `/api/campaigns/${ID_A}/preview`;
const campaign = catalogRow(ID_A, { categories: [{ scheme: 'sciscape', code: 'campaign' }] });
describe('campaign paper previews', () => {
  it('returns a bounded, edge-cached list from the branch paper query and invalidates on version change', async () => {
    const h = new Harness();
    let modEvent = 1;
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: modEvent } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_member_papers = (p) => {
      expect(p.get('p_id')).toBe(ID_A);
      expect(p.get('p_limit')).toBe('6');
      return {
        body: {
          papers: Array.from({ length: 6 }, (_, i) => ({
            ...catalogRow(String(i).repeat(64), { abstract: 'x'.repeat(600) }),
            included_by: i === 0 ? [ID_A] : [],
            contributes_to: i === 0 ? [] : [ID_A],
          })),
        },
      };
    };
    const res = await h.call(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=15, s-maxage=30, stale-while-revalidate=60');
    const body = (await res.json()) as { papers: { abstract: string }[]; has_more: boolean };
    expect(body.papers).toHaveLength(5);
    expect(body.papers[0]?.abstract).toHaveLength(480);
    expect(body.papers.map((paper) => (paper as { membership?: string[] }).membership).slice(0, 2)).toEqual([
      ['included'],
      ['contributed'],
    ]);
    expect(body.has_more).toBe(true);

    const cached = await h.call(path);
    expect(cached.status).toBe(200);
    expect(cached.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('campaign_member_papers')).toHaveLength(1);
    expect(await (await h.call(path, { method: 'HEAD' })).text()).toBe('');

    modEvent = 2;
    const refreshed = await h.call(path);
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get('X-Sciscape-Cache')).toBeNull();
    expect(h.sb.rpcCalls('campaign_member_papers')).toHaveLength(2);
  });

  it.each([[], [catalogRow(ID_A)], [{ ...campaign, revoked: true }]])(
    'does not preview missing, ordinary, or revoked campaigns: %j',
    async (...rows) => {
      const h = new Harness();
      h.sb.catalog.publications = () => ({ body: rows });
      expect((await h.call(path)).status).toBe(404);
      expect(h.sb.rpcCalls('campaign_member_papers')).toHaveLength(0);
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
    h.sb.rpc.campaign_member_papers = () => ({ status: 503 });
    expect((await h.call(path)).status).toBe(503);
  });
});
