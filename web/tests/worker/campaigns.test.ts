import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B, ID_C } from '../helpers.ts';

const categories = [{ scheme: 'sciscape', code: 'campaign' }];
const legacyCategories = [{ scheme: 'sci-campaign', code: 'charter' }];
const campaign = catalogRow(ID_A, { title: 'Campaign: open gait research', categories });
const target = `sci:sha256:${ID_A}`;

describe('campaigns', () => {
  it('places field tabs between the persistent introduction and the citation preview', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_catalog = (p) => ({
      body: p.get('p_kind') === 'field' ? [campaign] : [],
    });
    const selected = await (await h.call('/campaigns?field=neuroscience')).text();
    expect(selected).toContain('<title>Research campaigns · sciscape</title>');
    expect(selected).toContain('<h1>Research campaigns</h1>');
    expect(selected).toContain('href="/campaigns?field=neuroscience" aria-current="page">Neuroscience');
    expect(selected).toContain('Search Neuroscience papers');
    const intro = selected.indexOf('Explain the tiling method');
    const tabs = selected.indexOf('aria-label="Campaign fields"');
    const preview = selected.indexOf('Colors mark depth in the tree. Select the eye icon to preview citing papers.');
    expect(intro).toBeGreaterThan(-1);
    expect(tabs).toBeGreaterThan(intro);
    expect(preview).toBeGreaterThan(tabs);
    const all = await (await h.call('/campaigns')).text();
    expect(all).toContain('aria-label="All campaigns" aria-current="page">All');
  });

  it('shows recent campaigns until there are campaigns with ten distinct citing papers', async () => {
    const h = new Harness();
    let count = 0;
    h.sb.rpc.search_catalog = () => ({ body: [] });
    h.sb.rpc.campaign_catalog = (p) => {
      if (p.get('p_kind') === 'branches') {
        return {
          body: p.get('p_targets')?.includes(ID_A)
            ? [catalogRow(ID_B, { title: 'Campaign: a narrower question', proven_at: '2026-11-06T15:00:00Z', targets: [target] })]
            : [],
        };
      }
      const featured = p.get('p_kind') === 'featured';
      return { body: featured && count < 10 ? [] : [{ ...campaign, citing_papers: count }] };
    };
    const directory = await (await h.call('/campaigns')).text();
    expect(directory.split('</header>', 1)[0]).toContain('<a class="header-campaigns" href="/campaigns" aria-current="page">Campaigns</a>');
    expect(directory.split('</header>', 1)[0]).toContain('<a class="header-about" href="/about">About</a>');
    expect(directory).not.toContain('catalog-about-link');
    expect(directory).toContain(`href="/p/${ID_A}"`);
    expect(directory).toContain('<h1>Research campaigns</h1>');
    expect(directory).toContain('<summary>Explain the tiling method</summary>');
    expect(directory).toContain(`href="#campaign-${ID_A}">Open gait research</a>`);
    expect(directory).toContain('>A narrower question</a>');
    expect(directory).not.toContain('Campaign: ');
    const [root, child] = directory.split('>A narrower question</a>');
    expect(root).toContain('>lab.example</bdi></a>');
    expect(root).not.toContain('<time');
    expect(root).toContain(`data-report-id="${ID_A}"`);
    expect(child).not.toContain('by <time');
    expect(child).toContain('class="tree-actions"');
    expect(child).toContain(`data-report-id="${ID_B}"`);
    expect(child).toContain(`data-copy-url="https://sciscape.test/p/${ID_B.slice(0, 12)}"`);
    count = 9;
    const recent = await (await h.call('/')).text();
    expect(recent.split('</header>', 1)[0]).toContain('<a class="header-campaigns" href="/campaigns">Campaigns</a>');
    expect(recent).toContain('<h2>Recent campaigns</h2>');
    expect(recent).toContain('>Open gait research</a>');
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
      h.sb.catalog.publications = () => ({ body: [{ ...campaign, categories: markers }] });
      const res = await h.call(`/p/${ID_A}`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body.split('</header>', 1)[0]).toContain('<a class="header-campaigns" href="/campaigns">Campaigns</a>');
      expect(body.split('</header>', 1)[0]).toContain('<a class="header-about" href="/about">About</a>');
      expect(body).not.toContain('catalog-about-link');
      expect(body).not.toContain('Copy citation');
      expect(body).not.toContain('>sciscape: campaign</a>');
      expect(body).not.toContain('>sci-campaign: charter</a>');
      expect(body).not.toContain('>Read campaign</a>');
      expect(body).toContain('No public papers cite this campaign yet.');
      expect(body).toContain('data-copy-prompt="You are a researcher using SCI.');
      expect(body).toContain('Contribute to this campaign.\n&quot;Open gait research&quot;');
      expect(body).toContain(`sci read ${target} --in https://sciscape.test\n`);
      expect(body).toContain(`\nhttps://sciscape.test/p/${ID_A}\n`);
      expect(body).toContain('For a subquestion, use its canonical ID from the catalog.');
      expect(body).toContain('an unsigned SCI draft');
      expect(body).toContain('hand the draft off for independent\nreview');
      expect(body).not.toContain('evaluate the examples under Community workflows');
      expect(body).toContain('<h1 id="campaign-title">Open gait research</h1>');
      expect(body).toContain('"name":"Campaign: open gait research"');
      expect(body).not.toContain('shared-workflows');
      expect(body).toContain('id="reader-app"');
      expect(body.indexOf('data-copy-prompt')).toBeLessThan(body.indexOf('id="campaign-title"'));
      expect(body).not.toContain('id="research-map"');
      expect(body).toContain(`rel="canonical" href="https://sciscape.test/p/${ID_A}"`);
    },
  );

  it('shows community workflows directly below the abstract and links discovery from the handoff', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [{ ...campaign, citing_papers: 1 }] });
    h.sb.rpc.campaign_catalog = (p) => {
      if (p.get('p_kind') === 'workflows') {
        expect(p.get('p_targets')).toBe(`{${target}}`);
        expect(p.get('p_limit')).toBe('3');
        return {
          body: [catalogRow(ID_B, { title: 'Matched-routes workflow' }), catalogRow(ID_C, { title: 'Repeat measurements workflow' })],
        };
      }
      return { body: p.get('p_kind') === 'papers' ? [catalogRow('d'.repeat(64), { title: 'Measured routes' })] : [] };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const workflows = body.split('<section class="campaign-workflows"')[1]?.split('</section>')[0];
    const papers = body.split('<section class="campaign-feed"')[1]?.split('</section>')[0];
    expect(workflows).toContain('<h2 id="workflow-heading">Community workflows and prompts</h2>');
    expect(workflows).toContain(`class="pub" data-id="${ID_B}"`);
    expect(workflows).toContain('Repeat measurements workflow');
    expect(papers).toContain('Measured routes');
    expect(papers).not.toContain('Matched-routes workflow');
    expect(body).toMatch(/<p class="abstract">[^<]*<\/p><\/section>\s*<section class="campaign-workflows"/);
    expect(body.indexOf('id="shared-workflows"')).toBeLessThan(body.indexOf('id="reader-app"'));
    expect(body.indexOf('id="reader-app"')).toBeLessThan(body.indexOf('id="cited-by"'));
    expect(body).toContain(
      'If a shared method would help, evaluate the examples under Community workflows and prompts on the campaign page.',
    );
    expect(body).not.toContain('Copy launch prompt');
  });

  it('serves an uncached campaign during a workflow lookup failure and shows workflows on recovery', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    let available = false;
    h.sb.rpc.campaign_catalog = (p) =>
      p.get('p_kind') === 'workflows'
        ? available
          ? { body: [catalogRow(ID_B, { title: 'Matched-routes workflow' })] }
          : { status: 503 }
        : { body: [] };
    const path = `/p/${ID_A}`;
    const degraded = await h.call(path);
    expect(degraded.status).toBe(200);
    expect(degraded.headers.get('Cache-Control')).toBe('no-store');
    expect(await degraded.text()).not.toContain('shared-workflows');
    available = true;
    expect(await (await h.call(path)).text()).toContain('Matched-routes workflow');
  });

  it('pages through distinct citing publications in admission order at the campaign URL', async () => {
    const h = new Harness();
    const papers = Array.from({ length: 51 }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [{ ...campaign, citing_papers: 51, citing_publications: 53 }] });
    h.sb.rpc.campaign_catalog = (p) => {
      if (p.get('p_kind') === 'branches' || p.get('p_kind') === 'workflows') return { body: [] };
      expect(p.get('p_kind')).toBe('papers');
      expect(p.get('p_targets')).toBe(`{${target}}`);
      expect(p.get('p_limit')).toBe('51');
      if (p.has('p_before_at')) {
        expect(p.get('p_before_id')).toBe(papers[49]?.id);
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
      { id: ID_A, title: 'Campaign: Root', parents: [], question: true },
      { id: ID_B, title: 'First branch', parents: [ID_A], question: true },
      { id: ID_C, title: 'Second branch', parents: [ID_A], question: true },
      { id: shared, title: 'Shared question', parents: [ID_C, ID_B, ID_C], question: true },
      { id: paper, title: 'Leaf result', parents: [shared], question: false },
    ];
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = (p) => ({
      body: records.filter((r) => p.get('id')?.includes(r.id)).map((r) => catalogRow(r.id, { title: r.title, categories })),
    });
    h.sb.rpc.campaign_catalog = (p) => {
      const targets = p.get('p_targets') ?? '';
      if (p.get('p_kind') === 'workflows') return { body: [] };
      if (p.get('p_kind') === 'papers') {
        return { body: targets.includes(shared) ? [catalogRow(paper, { title: 'Leaf result' })] : [] };
      }
      expect(p.get('p_kind')).toBe('branches');
      return {
        body: records
          .filter((r) => r.question && r.parents.some((id) => targets.includes(id)))
          .map((r) =>
            catalogRow(r.id, { title: r.title, targets: r.parents.filter((id) => targets.includes(id)).map((id) => `sci:sha256:${id}`) }),
          ),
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
    h.sb.rpc.campaign_info = (p) => ({
      body:
        p.get('p_scope') === shared
          ? {
              parents: [
                { id: ID_B, title: 'Second branch' },
                { id: ID_C, title: 'First branch' },
              ],
            }
          : p.get('p_scope') === ID_B
            ? { parents: [{ id: ID_A, title: 'Root' }] }
            : null,
    });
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
  });

  it('shows the five most recently active subcampaigns before the disclosure', async () => {
    const h = new Harness();
    const children = Array.from({ length: 7 }, (_, index) => ({
      ...catalogRow(String(index + 1).repeat(64), { title: `Subcampaign ${index + 1}` }),
      targets: [target],
    }));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = (p) => ({
      body: p.get('p_kind') === 'branches' && p.get('p_targets')?.includes(ID_A) ? children : [],
    });
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const [initial, collapsed] = body.split('id="research-map"')[1]?.split('<details class="tree-more">') ?? [];
    expect(initial).toContain('>Subcampaign 5</a>');
    expect(initial).not.toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('<summary>2 more subcampaigns</summary>');
    expect(collapsed).toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('>Subcampaign 7</a>');
  });

  it('expands a shared subtree under a visible parent before a collapsed occurrence', async () => {
    const h = new Harness();
    const first = 'b'.repeat(64);
    const second = 'c'.repeat(64);
    const shared = 'd'.repeat(64);
    const descendant = 'e'.repeat(64);
    const branchRow = (id: string, title: string, parents: string[]) => ({
      ...catalogRow(id, { title }),
      targets: parents.map((parent) => `sci:sha256:${parent}`),
    });
    const rows = [
      branchRow(first, 'First branch', [ID_A]),
      branchRow(second, 'Second branch', [ID_A]),
      ...Array.from({ length: 5 }, (_, index) => branchRow(String(index + 1).repeat(64), `First branch item ${index + 1}`, [first])),
      branchRow(shared, 'Shared subcampaign', [first, second]),
      branchRow(descendant, 'Shared descendant', [shared]),
    ];
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = (p) => {
      const requested = new Set(p.get('p_targets')?.slice(1, -1).split(','));
      return {
        body: p.get('p_kind') === 'branches' ? rows.filter((row) => row.targets.some((parent) => requested.has(parent))) : [],
      };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const tree = body.split('id="research-map"')[1]?.split('</section>')[0] ?? '';
    const [collapsedFirst, visibleSecond] = tree.split('>Second branch</a>');
    expect(collapsedFirst).toContain('<details class="tree-more">');
    expect(collapsedFirst).toContain('>Shared subcampaign</a>');
    expect(collapsedFirst).not.toContain('>Shared descendant</a>');
    expect(visibleSecond).toContain('>Shared subcampaign</a>');
    expect(visibleSecond?.match(/>Shared descendant<\/a>/g)).toHaveLength(1);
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
