import { expect, it } from 'vitest';
import { DEFAULT_VERSIONS, Harness, ID_A, ID_B } from '../helpers.ts';

it('routes signed rating submissions through the Worker and keeps the public catalog read-only', async () => {
  const h = new Harness();
  h.sb.functions['submit-rating'] = () => ({ status: 201, body: { id: ID_B, revision: 1 } });
  const result = await h.call('/api/submit/rating', { method: 'POST', ip: '203.0.113.5', body: 'signed multipart' });
  expect(result.status).toBe(201);
  expect(await result.json()).toEqual({ id: ID_B, revision: 1 });
  expect((await h.call('/api/submit/rating')).status).toBe(405);
  expect((await h.call('/api/catalog/ratings', { method: 'POST' })).status).toBe(405);
  expect((await h.call('/api/catalog/rating_grants')).status).toBe(404);
});

it('serves repeat lookups at the edge while the moderation snapshot is fresh', async () => {
  const h = new Harness();
  h.env.CACHE_VERSIONS_TTL = '5';
  h.sb.catalog.ratings = (params) => ({ body: [{ publication_id: params.get('publication_id')?.slice(3) }] });
  const path = `/api/catalog/ratings?publication_id=eq.${ID_A}&rubric=eq.discovery%2F0.1`;
  expect(await (await h.call(path)).json()).toEqual([{ publication_id: ID_A }]);
  const requests = h.sb.requests.length;
  expect((await h.call(path)).headers.get('X-Sciscape-Cache')).toBe('hit');
  expect(h.sb.requests).toHaveLength(requests);
  expect(h.sb.catalogCalls('ratings')).toHaveLength(1);
  expect(await (await h.call(path.replace(ID_A, ID_B))).json()).toEqual([{ publication_id: ID_B }]);
});

it('invalidates cached ratings when moderation changes', async () => {
  const h = new Harness();
  let hidden = false;
  h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: hidden ? 2 : 1 } });
  h.sb.catalog.ratings = () => ({ body: hidden ? [] : [{ publication_id: ID_A }] });
  expect(await (await h.call('/api/catalog/ratings')).json()).toHaveLength(1);
  hidden = true;
  expect(await (await h.call('/api/catalog/ratings')).json()).toEqual([]);
});

it('exposes signed finding records separately from ratings', async () => {
  const h = new Harness();
  h.sb.catalog.rating_details = () => ({ body: [{ rating_id: ID_A }] });
  expect(await (await h.call(`/api/catalog/rating_details?rating_id=eq.${ID_A}`)).json()).toEqual([{ rating_id: ID_A }]);
  expect((await h.call('/api/catalog/rating_details', { method: 'POST' })).status).toBe(405);
});
