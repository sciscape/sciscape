import { expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B } from '../helpers.ts';

const path = `/api/campaigns/${ID_A}/prompts`;
const campaign = catalogRow(ID_A, { categories: [{ scheme: 'sciscape', code: 'campaign' }] });
it('lists bounded packs and carries the cursor to the existing citation query', async () => {
  const h = new Harness();
  h.sb.catalog.publications = () => ({ body: [campaign] });
  h.sb.rpc.campaign_catalog = (p) => {
    expect(p.get('p_kind')).toBe('prompts');
    expect(p.get('p_limit')).toBe('21');
    expect(p.get('p_targets')).toBe(`{sci:sha256:${ID_A}}`);
    if (p.has('p_before_at')) {
      expect(p.get('p_before_id')).toBe('19'.padStart(64, '0'));
      return { body: [catalogRow(ID_B)] };
    }
    return {
      body: Array.from({ length: 21 }, (_, n) => catalogRow(String(n).padStart(64, '0'), { publisher_names: [{ name: 'Named lab' }] })),
    };
  };
  const res = await h.call(path);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  const data = (await res.json()) as { packs: { publisher: string }[]; next: string };
  expect(data.packs).toHaveLength(20);
  expect(data.packs[0]?.publisher).toBe('Named lab');
  expect(((await (await h.call(`${path}?cursor=${encodeURIComponent(data.next)}`)).json()) as { packs: unknown[] }).packs).toHaveLength(1);
});
it('enforces campaign visibility, methods, and cursor validation', async () => {
  const h = new Harness();
  expect((await h.call(path)).status).toBe(404);
  h.sb.catalog.publications = () => ({ body: [{ ...campaign, revoked: true }] });
  expect((await h.call(path)).status).toBe(404);
  expect(h.sb.rpcCalls('campaign_catalog')).toHaveLength(0);
  expect((await h.call(`${path}?cursor=bad`)).status).toBe(400);
  expect((await h.call(path, { method: 'POST' })).status).toBe(405);
  expect((await h.call('/api/campaigns/bad/prompts')).status).toBe(400);
  expect((await h.call(path, { method: 'OPTIONS' })).status).toBe(204);
  h.sb.catalog.publications = () => ({ body: [campaign] });
  h.sb.rpc.campaign_catalog = () => ({ status: 503 });
  expect((await h.call(path)).status).toBe(503);
});
