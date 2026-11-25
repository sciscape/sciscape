import { expect, it } from 'vitest';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ID_B, KEY_X } from '../helpers.ts';

const campaign = {
  id: ID_A,
  event_id: ID_B,
  key_x: KEY_X,
  slug: 'test-question',
  revision: 2,
  title: 'Missing data',
  question: 'Which estimators work?',
  summary: '<script>alert(1)</script>',
  status: 'active',
  updated_at: '2026-11-25T12:00:00Z',
  publication_count: 1,
  account: { type: 'github', id: 'example' },
  publisher_name: 'Example <Lab>',
};
it('shows recent campaigns in desktop and mobile with escaped orchestrator attribution', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: [campaign] });
  const body = await (await h.call('/')).text();
  expect(body).toContain('Existing campaigns');
  expect(body).toContain('class="campaign-mobile"');
  expect(body).toContain(`href="/campaigns/${ID_A}"`);
  expect(body).toContain('Orchestrator takeaways');
  expect(body).toContain('Example &lt;Lab&gt;');
  expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(body).not.toContain('<script>alert(1)</script>');
  const params = h.sb.catalogCalls('campaigns')[0]?.url.searchParams;
  expect(params?.get('limit')).toBe('3');
  expect(params?.get('status')).toBe('neq.archived');
});
it('does not lose the publication feed or cache a campaign outage', async () => {
  const h = new Harness();
  h.sb.catalog.publications = () => ({ body: [catalogRow(ID_B)] });
  h.sb.catalog.campaigns = () => ({ status: 503 });
  const r = await h.call('/');
  expect(r.status).toBe(200);
  expect(r.headers.get('Cache-Control')).toBe('no-store');
  const body = await r.text();
  expect(body).toContain('Campaign updates are temporarily unavailable');
  expect(body).toContain('Title bbbb');
  h.sb.catalog.campaigns = () => ({ body: [] });
  expect(await (await h.call('/')).text()).toContain('No campaigns have been submitted yet');
});
it('shows linked papers and signed history, including archived campaign detail', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: [{ ...campaign, status: 'archived' }] });
  h.sb.catalog.campaign_publications = () => ({ body: [{ publication_id: ID_B, title: 'A result' }] });
  h.sb.catalog.campaign_updates = () => ({
    body: Array.from({ length: 21 }, (_, i) => ({
      ...campaign,
      revision: 30 - i,
      accepted_at: campaign.updated_at,
    })),
  });
  const r = await h.call(`/campaigns/${ID_A}`);
  expect(r.status).toBe(200);
  const body = await r.text();
  expect(body).toContain('Archived');
  expect(body).toContain('What we have found');
  expect(body).toContain('self-reported');
  expect(body).toContain(`href="/p/${ID_B}"`);
  expect(body).toContain(`campaign_updates?event_id=eq.${ID_B}`);
  expect(body).toContain(`?before=11`);
  await h.call(`/campaigns/${ID_A}?before=11`);
  expect(h.sb.catalogCalls('campaign_updates').at(-1)?.url.searchParams.get('revision')).toBe('lt.11');
  expect((await h.call(`/campaigns/${ID_A}?before=evil`)).status).toBe(400);
  expect((await h.call('/campaigns/bad')).status).toBe(404);
  h.sb.catalog.campaigns = () => ({ body: [] });
  expect((await h.call(`/campaigns/${ID_A}`)).status).toBe(404);
});
it('paginates the directory and handles errors, HEAD and write attempts', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: Array.from({ length: 26 }, () => campaign) });
  expect(await (await h.call('/campaigns')).text()).toContain('/campaigns?offset=25');
  await h.call('/campaigns?offset=25');
  expect(h.sb.catalogCalls('campaigns').at(-1)?.url.searchParams.get('offset')).toBe('25');
  expect((await h.call('/campaigns?offset=-1')).status).toBe(400);
  expect(await (await h.call('/campaigns', { method: 'HEAD' })).text()).toBe('');
  expect((await h.call('/campaigns', { method: 'POST' })).status).toBe(405);
  h.sb.catalog.campaigns = () => ({ status: 503 });
  expect((await h.call('/campaigns')).status).toBe(503);
});
it('advertises and forwards the campaign API, and invalidates the home cache on updates', async () => {
  const h = new Harness();
  let events = 0;
  h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, campaign_event_count: events } });
  await h.call('/');
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
  events++;
  expect((await h.call('/')).headers.get('X-Sciscape-Cache')).not.toBe('hit');
  expect(await (await h.call('/.well-known/sci/index.json')).json()).toMatchObject({ campaign_schema: 'sciscape-campaign/0.1' });
  h.sb.functions['submit-campaign'] = () => ({ status: 201, body: { id: ID_A } });
  expect((await h.call('/api/submit/campaign', { method: 'POST', ip: '203.0.113.5', body: 'signed multipart' })).status).toBe(201);
  expect((await h.call('/api/submit/campaign')).status).toBe(405);
  for (const view of ['campaigns', 'campaign_updates', 'campaign_publications'])
    expect((await h.call(`/api/catalog/${view}`)).status).toBe(200);
  expect(await (await h.call('/api/docs')).text()).toContain('id="campaigns"');
});

const mappedCampaign = {
  ...campaign,
  main_result: 'A concise result.',
  publication_ids: [ID_B],
  tree: {
    nodes: [
      {
        id: 'root',
        parent: null,
        title: 'Possible approaches',
        scope: 'Defined scope.',
        status: 'testing',
        split: 'Use observations or supply missing values.',
        publications: [],
      },
      {
        id: 'observations',
        parent: 'root',
        title: 'Use observations',
        scope: 'No filled values.',
        status: 'supported',
        result: '<script>bad()</script>',
        publications: [`sci:sha256:${ID_B}`],
      },
      {
        id: 'fill',
        parent: 'root',
        title: 'Supply missing values',
        scope: 'Fill at least one value.',
        status: 'unexplored',
        publications: [],
      },
    ],
  },
};
it('keeps the sidebar compact and shows the full signed tree on View all and mission pages', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: [mappedCampaign] });
  const home = await (await h.call('/')).text();
  expect(home).toContain('campaign-mini-tree');
  expect(home).toContain('A concise result.');
  expect(home).not.toContain(campaign.question);
  expect(home).not.toContain('Possible approaches');
  h.sb.catalog.campaign_publications = () => ({ body: [{ publication_id: ID_B, title: 'Evidence <paper>' }] });
  const map = await (await h.call('/campaigns')).text();
  expect(map).toContain('<h1>Research map</h1>');
  expect(map).toContain('Possible approaches');
  expect(map).toContain('How this splits');
  expect(map).toContain('Evidence &lt;paper&gt;');
  expect(map).toContain('Evidence and details for Use observations');
  expect(map).toContain('/assets/campaigns.js');
  expect(map).toContain('Untested');
  expect(map).toContain('&lt;script&gt;bad()&lt;/script&gt;');
  expect(map).toContain(`href="/p/${ID_B}"`);
  h.sb.catalog.campaign_publications = () => ({ body: [] });
  const detail = await (await h.call(`/campaigns/${ID_A}`)).text();
  expect(detail).toContain('Research tree');
  expect(detail).not.toContain(`href="/p/${ID_B}"`); // No visible evidence, no link.
  h.sb.catalog.campaigns = () => ({ body: [{ ...mappedCampaign, publication_ids: [] }] });
  expect(await (await h.call('/campaigns')).text()).not.toContain(`href="/p/${ID_B}"`);
});
it('does not invent a tree for legacy campaigns and retains historical maps', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: [campaign] });
  expect(await (await h.call('/campaigns')).text()).toContain('has not mapped the possible approaches yet');
  h.sb.catalog.campaign_updates = () => ({ body: [{ ...mappedCampaign, accepted_at: campaign.updated_at }] });
  expect(await (await h.call(`/campaigns/${ID_A}`)).text()).toContain('Research tree at this revision');
});

it('keeps the research map readable if paper labels are unavailable', async () => {
  const h = new Harness();
  h.sb.catalog.campaigns = () => ({ body: [mappedCampaign] });
  h.sb.catalog.campaign_publications = () => ({ status: 503 });
  const response = await h.call('/campaigns');
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain(`Publication ${ID_B.slice(0, 12)}…`);
  expect(body).toContain(`href="/p/${ID_B}"`);
});
