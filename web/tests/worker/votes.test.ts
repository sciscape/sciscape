import { expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/cursor.ts';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ID_B, KEY_X } from '../helpers.ts';

it('Smart sort distinguishes unrated papers from votes and preserves citation counts', async () => {
  const position = { id: ID_A, accepted_at: '2026-11-11T12:00:00Z', count: -1 };
  const cursor = encodeCursor({}, 'rated', position);
  expect(decodeCursor(cursor, {}, 'rated')).toEqual(position);
  expect(decodeCursor(cursor, {}, 'cited')).toBeNull();
  const old = { ...JSON.parse(Buffer.from(cursor, 'base64url').toString()), v: 1 };
  expect(decodeCursor(Buffer.from(JSON.stringify(old)).toString('base64url'), {}, 'rated')).toBeNull();
  const h = new Harness();
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { vote_score: -3, upvotes: 2, downvotes: 5, citing_publications: 7 })] });
  const response = await h.call('/?sort=rated');
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain('Smart sort');
  expect(body).toContain('Top voted');
  expect(body).toContain('2 account upvotes, 5 account downvotes');
  expect(body).toContain('7 citations');
});

it('Top voted orders by net account votes and keeps negative cursor counts', async () => {
  const position = { id: ID_B, accepted_at: '2026-11-11T12:00:00Z', count: -4 };
  const cursor = encodeCursor({}, 'voted', position);
  expect(decodeCursor(cursor, {}, 'voted')).toEqual(position);
  expect(decodeCursor(cursor, {}, 'rated')).toBeNull();
  const h = new Harness();
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { vote_score: 3, upvotes: 3, downvotes: 0 })] });
  const response = await h.call('/?sort=voted');
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('3 account upvotes');
});

it('vote pages escape reasons, show signed records and paginate by key', async () => {
  const h = new Harness();
  h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
  h.sb.catalog.votes = () => ({
    body: Array.from({ length: 21 }, () => ({
      id: ID_B,
      key_x: KEY_X,
      value: -1,
      revision: 2,
      reason: '<script>alert(1)</script>',
      review: `sci:sha256:${ID_B}`,
      revoked: false,
      eligible_accounts: [{ type: 'huggingface', id: 'Reviewer' }],
      publisher_names: [{ account: { type: 'huggingface', id: 'Reviewer' }, name: 'Reviewer <Name>' }],
    })),
  });
  const response = await h.call(`/p/${ID_A}`);
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain('id="votes"');
  expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(body).toContain('Reviewer &lt;Name&gt;');
  expect(body).toContain('class="citation vote-row"');
  expect(body).toContain('href="https://huggingface.co/Reviewer" rel="nofollow" aria-label="Hugging Face profile: Reviewer"');
  expect(body).toContain('affiliation-icon--huggingface" aria-hidden="true"></span><bdi>Reviewer</bdi>');
  expect(body).not.toContain('not counted');
  expect(body).toContain(`href="/p/${ID_B}" rel="nofollow"`);
  expect(body).not.toContain('<script>alert(1)</script>');
  expect(body).toContain(`?votes_after=${KEY_X}#votes`);
  expect(body).toContain(`/api/catalog/votes?id=eq.${ID_B}`);
  expect((await h.call(`/p/${ID_A}?votes_after=bad`)).status).toBe(400);
  const next = await h.call(`/p/${ID_A}?votes_after=${KEY_X}`);
  expect(next.headers.get('X-Robots-Tag')).toBe('noindex');
  expect(h.sb.catalogCalls('votes').at(-1)?.url.searchParams.get('key_x')).toBe(`gt.${KEY_X}`);
});

it('new votes invalidate cached totals and vote API routes use the existing gateway', async () => {
  const h = new Harness();
  let events = 0;
  h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, vote_event_count: events } });
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { upvotes: events })] });
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).not.toBe('hit');
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
  events++;
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).not.toBe('hit');
  h.sb.functions['submit-vote'] = () => ({ status: 201, body: { id: ID_B, revision: 1 } });
  expect((await h.call('/api/submit/vote', { method: 'POST', ip: '203.0.113.5', body: 'signed multipart' })).status).toBe(201);
  expect((await h.call('/api/submit/vote', { method: 'GET' })).status).toBe(405);
  expect((await h.call('/api/catalog/votes')).status).toBe(200);
  expect((await h.call('/api/catalog/domain_votes')).status).toBe(200);
  expect((await h.call('/api/catalog/account_votes')).status).toBe(200);
});

it('attaching domain evidence invalidates cached pages without a new vote event', async () => {
  const h = new Harness();
  let claims = 1;
  h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, vote_event_count: 1, vote_claim_count: claims } });
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { upvotes: claims })] });
  await h.call('/');
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
  claims++;
  const updated = await h.call('/');
  expect(updated.headers.get('X-Sciscape-Cache')).not.toBe('hit');
  expect(await updated.text()).toContain('Net score +2');
});
