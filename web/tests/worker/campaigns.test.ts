import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B, ID_C } from '../helpers.ts';

const categories = [{ scheme: 'sciscape', code: 'campaign' }];
const legacyCategories = [{ scheme: 'sci-campaign', code: 'charter' }];
const operands = [categories, legacyCategories].map((c) => JSON.stringify(JSON.stringify(c)));
const campaignFilter = `(${operands.map((c) => `categories.cs.${c}`).join(',')})`;
const paperFilter = `(${operands.map((c) => `categories.not.cs.${c}`).join(',')})`;
const campaign = catalogRow(ID_A, { title: 'Open gait research', categories });
const target = `sci:sha256:${ID_A}`;

describe('campaigns', () => {
  it('shows recent campaigns until there are campaigns with ten distinct citing papers', async () => {
    const h = new Harness();
    let count = 0;
    h.sb.rpc.search_catalog = () => ({ body: [] });
    h.sb.catalog.publications = (p) => {
      if (p.has('mentions.target_key')) {
        expect(p.get('or')).toBe(campaignFilter);
        return {
          body: p.get('mentions.target_key')?.includes(ID_A)
            ? [catalogRow(ID_B, { title: 'A narrower question', proven_at: '2026-11-06T15:00:00Z', mentions: [{ target_key: target }] })]
            : [],
        };
      }
      expect(p.get('or')).toBe(campaignFilter);
      expect(p.get('revoked')).toBe('eq.false');
      const threshold = p.get('citing_papers');
      if (threshold) expect(threshold).toBe('gte.10');
      return { body: threshold && count < 10 ? [] : [{ ...campaign, citing_papers: count }] };
    };
    const directory = await (await h.call('/campaigns')).text();
    expect(directory).toContain(`href="/p/${ID_A}"`);
    expect(directory).toContain('<h1>Research campaigns</h1>');
    expect(directory).toContain('<summary>Explain the tiling method</summary>');
    expect(directory).toContain('>A narrower question</a>');
    const [root, child] = directory.split('>A narrower question</a>');
    expect(root).toContain('>lab.example</a>');
    expect(root).not.toContain('<time');
    expect(root).toContain(`data-report-id="${ID_A}"`);
    expect(child).toContain('by <time');
    expect(child).toContain(`data-report-id="${ID_B}"`);
    expect(child).toContain(`data-copy-url="https://sciscape.test/p/${ID_B.slice(0, 12)}"`);
    count = 9;
    const recent = await (await h.call('/')).text();
    expect(recent).toContain('<h2>Recent campaigns</h2>');
    expect(recent).toContain('Open gait research');
    expect(recent).toContain('An abstract about neural decoding.');
    count = 10;
    h.cache.store.clear();
    const homepage = await (await h.call('/')).text();
    expect(homepage).toContain('Open gait research');
    expect(homepage).not.toContain('<h2>Recent campaigns</h2>');
    expect(homepage).toContain('<h2>Active campaigns</h2>');
  });

  it.each([categories, legacyCategories, [...categories, ...legacyCategories]].map((markers) => ({ markers })))(
    'renders a signed campaign and its citation target for $markers',
    async ({ markers }) => {
      const h = new Harness();
      h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
      h.sb.catalog.publications = (p) => ({ body: p.has('mentions.target_key') ? [] : [{ ...campaign, categories: markers }] });
      const res = await h.call(`/p/${ID_A}`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain('Copy citation');
      expect(body).not.toContain('>sciscape: campaign</a>');
      expect(body).not.toContain('>sci-campaign: charter</a>');
      expect(body).not.toContain('>Read campaign</a>');
      expect(body).toContain('No public papers cite this campaign yet.');
      expect(body).toContain(`data-copy-prompt="Read the campaign at https://sciscape.test/p/${ID_A}`);
      expect(body).toContain(`{&quot;target&quot;:&quot;${target}&quot;}`);
      expect(body).toContain('<h1 id="campaign-title">Open gait research</h1>');
      expect(body).toContain('id="reader-app"');
      expect(body.indexOf('data-copy-prompt')).toBeLessThan(body.indexOf('id="campaign-title"'));
      expect(body).not.toContain('id="research-map"');
      expect(body).toContain(`rel="canonical" href="https://sciscape.test/p/${ID_A}"`);
    },
  );

  it('pages through distinct citing publications in admission order at the campaign URL', async () => {
    const h = new Harness();
    const papers = Array.from({ length: 51 }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => {
      if (p.get('id') === `eq.${ID_A}`) return { body: [{ ...campaign, citing_papers: 51, citing_publications: 53 }] };
      if (p.get('mentions.target_key')?.startsWith('in.')) return { body: [] };
      expect(p.get('and')).toBe(paperFilter);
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
    expect(body).toContain('Papers citing this campaign <span class="muted">(51)</span>');
    expect(body).toContain(`<article class="pub" data-id="${papers[0]?.id}">`);
    expect(body.indexOf('id="reader-app"')).toBeLessThan(body.indexOf('id="cited-by"'));
    const continuation = /href="([^"]+\?papers_cursor=[^"]+)"/.exec(body)?.[1];
    expect(continuation).toBeTruthy();
    const res = await h.call(continuation ?? '/');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await res.text()).toContain('An older paper');
  });

  it('draws a shared subcampaign under both parents and lists the paper on the leaf page', async () => {
    const h = new Harness();
    const shared = 'd'.repeat(64);
    const paper = 'e'.repeat(64);
    const records = [
      { id: ID_A, title: 'Root', parents: [], question: true },
      { id: ID_B, title: 'First branch', parents: [ID_A], question: true },
      { id: ID_C, title: 'Second branch', parents: [ID_A], question: true },
      { id: shared, title: 'Shared question', parents: [ID_C, ID_B, ID_C], question: true },
      { id: paper, title: 'Leaf result', parents: [shared], question: false },
    ];
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => {
      const filter = p.get('mentions.target_key');
      if (!filter) {
        return { body: records.filter((r) => p.get('id')?.includes(r.id)).map((r) => catalogRow(r.id, { title: r.title, categories })) };
      }
      if (filter.startsWith('eq.')) {
        expect(p.get('and')).toBe(paperFilter);
        return { body: filter === `eq.sci:sha256:${shared}` ? [catalogRow(paper, { title: 'Leaf result' })] : [] };
      }
      expect(p.get('revoked')).toBe('eq.false');
      expect(p.get('select')).toContain('mentions:citations!inner(target_key)');
      expect(p.get('or')).toBe(campaignFilter);
      return {
        body: records
          .filter((r) => r.question && r.parents.some((id) => filter.includes(id)))
          .map((r) => ({
            ...catalogRow(r.id, { title: r.title }),
            mentions: r.parents.filter((id) => filter.includes(id)).map((id) => ({ target_key: `sci:sha256:${id}` })),
          })),
      };
    };
    h.sb.catalog.citations = (p) => ({
      body: records.find((r) => p.get('source_id') === `eq.${r.id}`)?.parents.map((id) => ({ target: `sci:sha256:${id}` })) ?? [],
    });
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const sidebar = body.split('<aside class="record reader-sidebar"')[1]?.split('</aside>')[0] ?? '';
    const map = sidebar.split('id="research-map"')[1]?.split('</section>')[0] ?? '';
    const [first, second] = map.split('>Second branch</a>');
    expect(first).toContain('>First branch</a>');
    expect(first?.match(/>Shared question<\/a>/g)).toHaveLength(1);
    expect(second?.match(/>Shared question<\/a>/g)).toHaveLength(1);
    expect(sidebar).not.toContain('Leaf result');
    const leafPage = await (await h.call(`/p/${shared}`)).text();
    expect(leafPage.split('id="cited-by"')[1]?.split('</section>')[0]).toContain('>Leaf result</a>');
    const parentNav = leafPage.split('aria-label="Campaign folder"')[1]?.split('</nav>')[0] ?? '';
    expect(parentNav.split(ID_B)).toHaveLength(2);
    expect(parentNav.split(ID_C)).toHaveLength(2);
    expect(parentNav).toContain('<summary>2 parent folders</summary>');
    expect(body).not.toContain('class="parent-folders"');
    const singlePage = await (await h.call(`/p/${ID_B}`)).text();
    const singleNav = singlePage.split('aria-label="Campaign folder"')[1]?.split('</nav>')[0] ?? '';
    expect(singleNav).toContain(`<a href="/p/${ID_A}">Root</a>`);
    expect(singleNav).not.toContain('<details');
    expect(leafPage).toContain('>First branch</a> <span class="small muted">Parent campaign');
    expect(leafPage).toContain('>Second branch</a> <span class="small muted">Parent campaign');
  });

  it('shows the five most recently active subcampaigns before the disclosure', async () => {
    const h = new Harness();
    const children = Array.from({ length: 7 }, (_, index) => ({
      ...catalogRow(String(index + 1).repeat(64), { title: `Subcampaign ${index + 1}` }),
      mentions: [{ target_key: target }],
    }));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => {
      const filter = p.get('mentions.target_key');
      if (!filter) return { body: [campaign] };
      if (filter.startsWith('eq.')) return { body: [] };
      expect(p.get('order')).toBe('campaign_activity_at.desc,id.desc');
      return { body: filter.includes(ID_A) ? children : [] };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const [initial, collapsed] = body.split('id="research-map"')[1]?.split('<details class="tree-more">') ?? [];
    expect(initial).toContain('>Subcampaign 5</a>');
    expect(initial).not.toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('<summary>2 more subcampaigns</summary>');
    expect(collapsed).toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('>Subcampaign 7</a>');
  });

  it('keeps revoked and unmarked documents in the ordinary publication view', async () => {
    for (const row of [
      { ...campaign, revoked: true },
      { ...campaign, categories: [{ scheme: 'other', code: 'campaign' }] },
    ]) {
      const h = new Harness();
      h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
      h.sb.catalog.publications = () => ({ body: [row] });
      const body = await (await h.call(`/p/${ID_A}`)).text();
      expect(body).toContain('<h2>Cited by</h2>');
      expect(body).not.toContain('data-copy-prompt');
    }
  });
});
