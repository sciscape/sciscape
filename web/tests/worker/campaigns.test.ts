import { describe, expect, it } from 'vitest';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ID_B, ID_C } from '../helpers.ts';

const categories = [{ scheme: 'sciscape', code: 'campaign' }];
const legacyCategories = [{ scheme: 'sci-campaign', code: 'charter' }];
const campaign = catalogRow(ID_A, { title: 'Campaign: open gait research', categories });
const target = `sci:sha256:${ID_A}`;

describe('campaigns', () => {
  it('uses the shared logo and primary navigation on the homepage, directory, and About', async () => {
    const h = new Harness();
    for (const [path, current] of [
      ['/', null],
      ['/campaigns', 'Campaigns'],
      ['/about', 'About'],
    ] as const) {
      const response = await h.call(path);
      expect(response.status).toBe(200);
      const header = (await response.text()).match(/<header class="site-header">([\s\S]*?)<\/header>/)?.[1];
      expect(header).toContain('<a class="brand" href="/" aria-label="sciscape home">');
      expect(header).toContain('<span class="brand-label">sciscape</span>');
      expect(header).toContain('<nav class="site-nav" aria-label="Primary">');
      expect(header).toContain('class="header-campaigns" href="/campaigns"');
      expect(header).toContain('class="header-about" href="/about"');
      expect(header?.match(/aria-current="page">([^<]+)/)?.[1] ?? null).toBe(current);
    }
  });

  it('renders campaign roots and their subcampaign bylines in the directory', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: [] });
    h.sb.rpc.campaign_directory_page = () => ({ body: { as_of: '2026-11-07T12:00:00Z', rows: [{ ...campaign, papers_24h: 434 }] } });
    h.sb.rpc.campaign_tree = (p) => {
      expect(p.get('p_roots')).toBe(`{${ID_A}}`);
      return {
        body: {
          rows: [
            catalogRow(ID_B, {
              title: 'Campaign: a narrower question',
              proven_at: '2026-11-06T15:00:00Z',
              targets: [target],
              publisher_names: [{ account: { type: 'domain', id: 'lab.example' }, name: 'Branch Publisher' }],
            }),
          ],
          partial: false,
        },
      };
    };
    const directory = await (await h.call('/campaigns')).text();
    expect(h.sb.rpcCalls('campaign_tree')).toHaveLength(1);
    expect(h.sb.rpcCalls('campaign_catalog')).toHaveLength(0);
    expect(directory.split('</header>', 1)[0]).toContain('<a class="header-campaigns" href="/campaigns" aria-current="page">Campaigns</a>');
    expect(directory.split('</header>', 1)[0]).toContain('<a class="header-about" href="/about">About</a>');
    expect(directory).not.toContain('catalog-about-link');
    expect(directory).toContain(`href="/p/${ID_A}"`);
    expect(directory).toContain('<h1>Research campaigns</h1>');
    expect(directory).not.toContain('class="dr4-banner"');
    expect(directory).toContain('<summary>Explain the tiling method</summary>');
    expect(directory).toContain('</details>\n<a class="map-taste-link" href="/taste">Our taste document for agents</a>');
    expect(directory).toContain(`<article class="forest-card" id="campaign-${ID_A}">`);
    expect(directory).toContain('>A narrower question</a>');
    expect(directory).not.toContain('Campaign: ');
    const [root, child] = directory.split('>A narrower question</a>');
    expect(root).toContain('<p class="forest-stats">1 branch · 434 papers in the last day</p>');
    expect(root).toContain('Preview papers</summary>');
    expect(root).toContain('>lab.example</bdi></a>');
    expect(root).not.toContain('<time');
    expect(root).toContain(`data-report-id="${ID_A}"`);
    // Directory cards draw each tree as titles only; bylines stay on the campaign pages.
    expect(root).toContain(`<label class="forest-branch" for="pick-${ID_A.slice(0, 12)}-1">`);
    expect(child).not.toContain('>Branch Publisher</bdi>');
    expect(child).toContain(`href="/p/${ID_A}#answer-${ID_B}">See it in the full tree`);
  });

  it('caches the first ranking and keeps the same activity cutoff on the next page', async () => {
    const h = new Harness();
    const deps = h.deps();
    let current = new Date('2026-11-07T12:01:00Z');
    h.deps = () => ({ ...deps, now: () => current });
    const asOf = '2026-11-07T12:01:00.123456Z';
    const rows = Array.from({ length: 13 }, (_, index) => catalogRow(index.toString(16).repeat(64), { papers_24h: 20 - index }));
    h.sb.rpc.campaign_directory_page = (p) => {
      if (p.has('p_before_id')) {
        expect(p.get('p_before_count')).toBe('9');
        expect(p.get('p_before_at')).toBe(rows[11]?.accepted_at);
        expect(p.get('p_before_id')).toBe(rows[11]?.id);
        expect(p.get('p_as_of')).toBe(asOf);
        return { body: { as_of: asOf, rows: rows.slice(12) } };
      }
      expect(p.has('p_as_of')).toBe(false);
      return { body: { as_of: asOf, rows } };
    };
    const first = await (await h.call('/campaigns')).text();
    const next = first.match(/rel="next" href="([^"]+)"/)?.[1];
    if (!next) throw new Error('Missing campaign continuation');
    expect(first).toContain('More campaigns');
    current = new Date('2026-11-07T12:02:00Z');
    await h.call('/campaigns');
    expect(h.sb.rpcCalls('campaign_directory_page')).toHaveLength(1);
    h.sb.rpc.cache_versions = () => ({ body: { ...DEFAULT_VERSIONS, moderation_event_id: 2 } });
    await h.call('/campaigns');
    expect(h.sb.rpcCalls('campaign_directory_page')).toHaveLength(2);
    current = new Date('2026-11-07T12:00:58Z');
    const second = await (await h.call(next)).text();
    expect(second).toContain(`id="campaign-${rows[12]?.id}"`);
    expect(second).not.toContain('More campaigns');
    current = new Date('2026-11-07T12:56:01Z');
    expect((await h.call(next)).status).toBe(400);
  });

  it('puts daily field counts beside field names and campaign links on the following row', async () => {
    const h = new Harness();
    const fields = [
      { slug: 'neuroscience', name: 'Neuroscience', papers: 10, campaign_id: ID_A, campaign_title: 'Campaign: open gait research' },
      { slug: 'linguistics', name: 'Linguistics', papers: 7, campaign_id: ID_B, campaign_title: 'Campaign: word order' },
      { slug: 'history', name: 'History', papers: 5, campaign_id: ID_C, campaign_title: 'Campaign: historical earthquakes' },
      { slug: 'mathematics', name: 'Mathematics', papers: 1, campaign_id: 'd'.repeat(64), campaign_title: 'Campaign: sharp bounds' },
      { slug: 'biology', name: 'Biology', papers: 1, campaign_id: 'e'.repeat(64), campaign_title: 'Campaign: bird migration' },
    ];
    h.sb.rpc.campaign_field_activity = () => ({ body: { hours: 24, fields } });
    const today = await (await h.call('/')).text();
    expect(h.sb.rpcCalls('campaign_field_activity').map(({ url }) => url.searchParams.get('p_limit'))).toEqual(['5']);
    expect(today).toContain('<h2><a href="/campaigns" title="Browse fields and campaigns"><span>Active Fields</span><svg');
    expect(today).toContain('href="/campaigns?field=neuroscience"');
    expect(today).toContain('title="10 papers in this field in the last 24 hours">10 papers/day</span>');
    expect(today).not.toContain('href="/campaigns?field=biology"');
    expect(today).toContain('title="1 paper in this field in the last 24 hours">1 paper/day</span>');
    const sidebar = today.match(/<section class="field-activity">[\s\S]*?<\/section>/)?.[0];
    expect(sidebar?.match(/<a class="field-activity-campaign"/g)).toHaveLength(4);
    expect(sidebar).toMatch(/Linguistics<\/a><\/h3>.*7 papers\/day<\/span><\/div>\s*<a class="field-activity-campaign"/);
    expect(sidebar?.split(`href="/p/${ID_A}">Open gait research</a>`)).toHaveLength(2);
    expect(sidebar).toContain(`href="/p/${'d'.repeat(64)}">Sharp bounds</a>`);
    expect(sidebar).toContain('<a class="field-activity-more" href="/campaigns">More fields');
    expect(today).not.toContain('papers/h');

    const noOverflow = new Harness();
    noOverflow.sb.rpc.campaign_field_activity = () => ({ body: { hours: 24, fields: fields.slice(0, 4) } });
    expect(await (await noOverflow.call('/')).text()).not.toContain('class="field-activity-more"');
  });

  it('shows counts for fields without a campaign link alongside fields with a leader', async () => {
    const h = new Harness();
    const biology = { slug: 'biology', name: 'Biology', papers: 6, campaign_id: ID_A, campaign_title: 'Campaign: Prognostic signatures' };
    const machineLearning = { slug: 'machine-learning', name: 'Machine Learning', papers: 36, campaign_id: null, campaign_title: null };
    h.sb.rpc.campaign_field_activity = () => ({
      body: { hours: 24, fields: [biology], active_fields: [machineLearning, biology] },
    });
    const sidebar = (await (await h.call('/')).text()).match(/<section class="field-activity">[\s\S]*?<\/section>/)?.[0];
    expect(sidebar).toMatch(/Machine Learning<\/a><\/h3>.*36 papers\/day<\/span><\/div>\s*<\/li>/);
    expect(sidebar).toContain(`href="/p/${ID_A}">Prognostic signatures</a>`);
  });

  it('reuses the activity snapshot after an admission and withdraws cached campaign links immediately', async () => {
    const h = new Harness();
    const versions = {
      ...DEFAULT_VERSIONS,
      campaign_activity_snapshot_at: '2026-11-07T11:55:00Z',
      campaign_activity_snapshot_available: true,
    };
    let field = { slug: 'neuroscience', name: 'Neuroscience', papers: 1, campaign_id: ID_A, campaign_title: 'Campaign: hidden leader' };
    h.sb.rpc.cache_versions = () => ({ body: versions });
    h.sb.rpc.campaign_field_activity = () => ({ body: { hours: 24, fields: [field] } });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_C)] });

    expect(await (await h.call('/')).text()).toContain('Hidden leader');
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
    versions.latest_admission_at = '2026-11-07T12:01:00Z';
    expect(await (await h.call('/')).text()).toContain('Hidden leader');
    expect(h.sb.feedSearches()).toHaveLength(2);
    expect(h.sb.rpcCalls('campaign_field_activity')).toHaveLength(1);

    versions.campaign_activity_snapshot_available = false;
    const withdrawn = await h.call('/');
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.headers.get('Cache-Control')).toBe('no-cache');
    const html = await withdrawn.text();
    expect(html).toContain('Field activity is temporarily unavailable.');
    expect(html).toContain('Browse fields and campaigns');
    expect(html).toContain(`data-id="${ID_C}"`);
    expect(html).not.toContain('Hidden leader');
    expect(h.sb.rpcCalls('campaign_field_activity')).toHaveLength(1);
    const cachedWithdrawal = await h.call('/');
    expect(cachedWithdrawal.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(await cachedWithdrawal.text()).not.toContain('Hidden leader');
    expect(h.sb.feedSearches()).toHaveLength(3);

    versions.campaign_activity_snapshot_at = '2026-11-07T12:02:00Z';
    versions.campaign_activity_snapshot_available = true;
    field = { ...field, campaign_id: ID_B, campaign_title: 'Campaign: current leader' };
    expect(await (await h.call('/')).text()).toContain('Current leader');
    expect(h.sb.rpcCalls('campaign_field_activity')).toHaveLength(2);
  });

  it.each([true, false])('retries a null activity read with snapshot metadata present = %s', async (hasSnapshotMetadata) => {
    const h = new Harness();
    if (hasSnapshotMetadata) {
      h.sb.rpc.cache_versions = () => ({
        body: {
          ...DEFAULT_VERSIONS,
          campaign_activity_snapshot_at: '2026-11-07T11:55:00Z',
          campaign_activity_snapshot_available: true,
        },
      });
    }
    h.sb.rpc.campaign_field_activity = () => ({ body: null });
    const missed = await h.call('/');
    expect(missed.headers.get('Cache-Control')).toBe('no-store');
    expect(await missed.text()).toContain('Field activity is temporarily unavailable.');
    expect([...h.cache.store.keys()].some((key) => key.endsWith('/campaign-field-daily-v4'))).toBe(false);

    h.sb.rpc.campaign_field_activity = () => ({ body: { hours: 24, fields: [] } });
    const recovered = await h.call('/');
    expect(await recovered.text()).toContain('No field papers in the last 24 hours.');
    expect(h.sb.rpcCalls('campaign_field_activity')).toHaveLength(2);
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
      expect(body).toContain('No public papers cite this campaign or its subcampaigns yet.');
      expect(body).toContain('src="/assets/agents.js?');
      expect(body.match(/<dialog id="research-launch"/g)).toHaveLength(1);
      expect(body).toContain(`/sci:research --campaign ${ID_A.slice(0, 12)}</pre>`);
      expect(body.match(/data-research-launch aria-haspopup="dialog" aria-controls="research-launch"/g)).toHaveLength(2);
      const prompt = /<pre class="research-launch-box"[^>]*>([^<]+)<\/pre>/.exec(body)?.[1];
      expect(prompt).toContain(
        'You are a researcher using SCI. Read https://sciscape.test/AGENTS.md.\n\nHelp me contribute one result to this campaign.',
      );
      expect(prompt).toContain(`\n&quot;Open gait research&quot;\nhttps://sciscape.test/p/${ID_A}\n${target}\n`);
      expect(prompt).toContain('full SCI ID of the specific campaign or subquestion you address.');
      expect(prompt).toContain('ASD-STE100 Simplified Technical English.');
      expect(prompt).toContain('Use declarative titles');
      expect(prompt).toContain('Illustrate the results with figures or tables as appropriate.');
      expect(prompt).toContain(
        'Prepare your contribution as a signed SCI publication. Preserve the source code, data provenance, results, and instructions needed to inspect and reproduce the work. Show me the draft and ask me to confirm before publishing.',
      );
      expect(prompt).not.toContain('If a shared method would help');
      expect(body).toContain('<h1 id="campaign-title">Open gait research</h1>');
      expect(body).toContain('"name":"Campaign: open gait research"');
      expect(body).not.toContain('shared-workflows');
      expect(body).toMatch(
        /<section class="campaign-summary" id="campaign-summary"[^>]*hidden>[\s\S]*?data-campaign-summary[\s\S]*?<\/section>\s*<details class="campaign-charter" id="campaign-charter">[\s\S]*?Read the full charter[\s\S]*?id="reader-app"[\s\S]*?<\/details>/,
      );
      expect(body).not.toContain('class="campaign-details"');
      expect(body.indexOf('data-research-launch')).toBeLessThan(body.indexOf('id="campaign-title"'));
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
      return { body: [] };
    };
    h.sb.rpc.campaign_member_papers = () => ({
      body: { papers: [catalogRow('d'.repeat(64), { title: 'Measured routes' })] },
    });
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const workflows = body.split('<section class="campaign-workflows"')[1]?.split('</section>')[0];
    const papers = body.split('<section class="campaign-feed"')[1]?.split('</section>')[0];
    expect(workflows).toContain('<h2 id="workflow-heading">Community workflows and prompts</h2>');
    expect(workflows).toContain(`class="pub" data-id="${ID_B}"`);
    expect(workflows).toContain('Repeat measurements workflow');
    expect(papers).toContain('Measured routes');
    expect(papers).not.toContain('Matched-routes workflow');
    expect(body).toMatch(/<section class="publication-heading"[\s\S]*?<\/section>\s*<section class="campaign-workflows"/);
    expect(body.indexOf('id="shared-workflows"')).toBeLessThan(body.indexOf('id="reader-app"'));
    expect(body.indexOf('id="reader-app"')).toBeLessThan(body.indexOf('id="cited-by"'));
    expect(body).toContain('If a shared method would help, see Community workflows and prompts on the campaign page.');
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
    const papers = Array.from({ length: 52 }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [{ ...campaign, citing_papers: 51, citing_publications: 53 }] });
    h.sb.rpc.campaign_member_papers = (p) => {
      expect(p.get('p_id')).toBe(ID_A);
      expect(p.get('p_limit')).toBe('51');
      if (p.has('p_before_at')) {
        expect(p.get('p_before_id')).toBe(papers[49]?.id);
        return { body: { papers: [catalogRow(ID_B, { title: 'An older paper' })] } };
      }
      return { body: { papers: papers.slice(0, 51) } };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    expect(body).toContain('<h2>Papers in this campaign</h2>');
    expect(body).toContain('<a class="citation-count" href="#cited-by" title="Papers in this campaign">');
    expect(body).not.toMatch(/title="\d+ citing publications?"/);
    expect(body).toContain(`<article class="pub" data-id="${papers[0]?.id}">`);
    expect(body.indexOf('id="reader-app"')).toBeLessThan(body.indexOf('id="cited-by"'));
    const continuation = /href="([^"]+\?papers_cursor=[^"]+)"/.exec(body)?.[1];
    expect(continuation).toBeTruthy();
    const res = await h.call(continuation ?? '/');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    const older = await res.text();
    expect(older).toContain('An older paper');
    expect(older).toContain('<h2>Papers in this campaign</h2>');
    expect(older).not.toContain('Older papers');
  });

  it('shows immediate subcampaigns above the branch paper feed and keeps shared parent links', async () => {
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
      body: records
        .filter((r) => p.get('id')?.includes(r.id))
        .map((r) => catalogRow(r.id, { title: r.title, abstract: 'Campaign overview', keywords: ['neural decoding'], categories })),
    });
    h.sb.rpc.campaign_catalog = (p) => {
      const targets = p.get('p_targets') ?? '';
      if (p.get('p_kind') === 'workflows') return { body: [] };
      expect(p.get('p_kind')).toBe('branches');
      return {
        body: records
          .filter((r) => r.question && r.parents.some((id) => targets.includes(id)))
          .map((r) =>
            catalogRow(r.id, { title: r.title, targets: r.parents.filter((id) => targets.includes(id)).map((id) => `sci:sha256:${id}`) }),
          ),
      };
    };
    h.sb.rpc.campaign_member_papers = (p) => {
      const found = p.get('p_id') === shared || p.get('p_id') === ID_A;
      return { body: { papers: found ? [catalogRow(paper, { title: 'Leaf result' })] : [] } };
    };
    h.sb.rpc.campaign_info = (p) => ({
      body: {
        parents: [...new Set(records.find((r) => p.get('p_id') === r.id)?.parents ?? [])].map((id) => ({
          id,
          title: records.find((r) => r.id === id)?.title,
        })),
      },
    });
    h.sb.catalog.citations = (p) => {
      const record = records.find((r) => p.get('source_id') === `eq.${r.id}`);
      const references = record?.id === ID_A ? [ID_B] : (record?.parents ?? []);
      return { body: references.map((id) => ({ target: `sci:sha256:${id}` })) };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const [main, sidebar] = body.split('<aside class="record reader-sidebar"');
    const map = main?.split('id="research-map"')[1]?.split('</section>')[0];
    expect(main).toContain(
      '<p class="abstract">Campaign overview</p><div class="publication-topics"><span class="keywords">neural decoding</span>',
    );
    expect(map).toContain('>First branch</a>');
    expect(map).toContain('>Second branch</a>');
    expect(map).toContain(`data-report-id="${ID_B}"`);
    expect(map).toContain(`data-copy-url="https://sciscape.test/p/${ID_B.slice(0, 12)}"`);
    expect(map).not.toContain('>Shared question</a>');
    expect(main?.indexOf('id="reader-app"')).toBeLessThan(main?.indexOf('id="research-map"') ?? -1);
    expect(main?.indexOf('id="research-map"')).toBeLessThan(main?.indexOf('id="cited-by"') ?? -1);
    expect(sidebar).not.toContain('<h2>Access paper</h2>');
    expect(sidebar).toContain('<h2>Sources</h2>');
    expect(sidebar).toContain('id="references"');
    expect(sidebar).not.toContain('id="research-map"');
    expect(sidebar).not.toContain('publication-topics');
    expect(sidebar).not.toContain('Leaf result');
    expect(
      body
        .split('id="cited-by"')[1]
        ?.split('</section>')[0]
        ?.match(/>Leaf result<\/a>/g),
    ).toHaveLength(1);
    const leafPage = await (await h.call(`/p/${shared}`)).text();
    expect(leafPage.split('id="cited-by"')[1]?.split('</section>')[0]).toContain('>Leaf result</a>');
    const parentNav = leafPage.split('aria-label="Campaign folder"')[1]?.split('</nav>')[0] ?? '';
    expect(parentNav.split(ID_B)).toHaveLength(2);
    expect(parentNav.split(ID_C)).toHaveLength(2);
    expect(parentNav).toContain('<summary>2 parent folders</summary>');
    expect(body).not.toContain('class="parent-folders"');
    expect(body.split('aria-label="Campaign folder"')[1]?.split('</nav>')[0]).not.toContain(ID_B);
    const references = body.split('id="references"')[1]?.split('</section>')[0];
    expect(references).toContain('>First branch</a>');
    expect(references).not.toContain('Parent campaign');
    const singlePage = await (await h.call(`/p/${ID_B}`)).text();
    const singleNav = singlePage.split('aria-label="Campaign folder"')[1]?.split('</nav>')[0] ?? '';
    expect(singleNav).toContain(`<a href="/p/${ID_A}">Root</a>`);
    expect(singleNav).not.toContain('<details');
    expect(singlePage.split('id="research-map"')[1]?.split('</section>')[0]).toContain('>Shared question</a>');
    const secondPage = await (await h.call(`/p/${ID_C}`)).text();
    expect(secondPage.split('id="research-map"')[1]?.split('</section>')[0]).toContain('>Shared question</a>');
    expect(leafPage).toContain('>First branch</a> <span class="small muted">Parent campaign');
    expect(leafPage).toContain('>Second branch</a> <span class="small muted">Parent campaign');
  });

  it('shows papers the campaign cites as labelled members in the map, counts, and feed', async () => {
    const h = new Harness();
    const child = 'f'.repeat(64);
    const included = Array.from({ length: 5 }, (_, i) =>
      catalogRow(String(i + 1).repeat(64), {
        title: `Background ${i + 1}`,
        abstract: 'First sentence of the abstract. Second sentence adds detail. A third sentence is left out.',
        display: i === 0 ? [{ path: 'figures/fit.png', caption: 'Fit residuals' }] : [],
        membership: 'included',
      }),
    );
    const contributed = catalogRow('9'.repeat(64), { title: 'A new contribution', membership: 'contributed' });
    const childPaper = catalogRow('8'.repeat(64), { title: 'Subquestion background', membership: 'included' });
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = (p) => ({
      body: p.get('p_kind') === 'branches' ? [catalogRow(child, { title: 'Campaign: Subquestion', targets: [target], categories })] : [],
    });
    h.sb.rpc.campaign_member_previews = (p) => {
      expect(p.get('p_id')).toBe(ID_A);
      return {
        body: {
          counts: { included: 6, contributed: 1, total: 7 },
          groups: [
            { campaign_id: ID_A, included: 5, contributed: 1, total: 6, papers: [...included, contributed] },
            { campaign_id: child, included: 1, contributed: 0, total: 1, papers: [childPaper] },
          ],
        },
      };
    };
    h.sb.rpc.campaign_member_papers = () => ({
      body: {
        papers: [
          { ...contributed, included_by: [], contributes_to: [ID_A] },
          { ...included[0], included_by: [ID_A], contributes_to: [] },
        ],
      },
    });
    const res = await h.call(`/p/${ID_A}`);
    expect(res.headers.get('Cache-Control')).toBe('no-cache');
    const body = await res.text();
    const main = body.split('<aside class="record reader-sidebar"')[0] ?? '';
    const map = main.split('id="research-map"')[1]?.split('</section>')[0] ?? '';
    const [visible, rest] = map.split('<details class="tree-more">');
    expect(body).toContain('<section class="campaign-map" id="research-map"');
    expect(map).toContain('<p class="map-counts">7 papers: 6 included by the campaign, 1 contributed</p>');
    expect(map).toContain('<span class="tree-question">Open gait research</span>');
    expect(visible).toContain('>Background 1</a> <span class="membership-label membership-included"');
    expect(visible).toContain('>Background 3</a>');
    expect(visible).not.toContain('>Background 4</a>');
    expect(visible).toContain('<p class="tree-abstract">First sentence of the abstract. Second sentence adds detail.</p>');
    expect(visible).toContain(
      `<div class="pub-thumbnail tree-paper-figure" data-sci-id="${'1'.repeat(64)}" data-sci-path="figures/fit.png"`,
    );
    expect(visible).toContain('data-sci-alt="Fit residuals"');
    expect(rest).toContain('<summary>3 more papers</summary>');
    expect(rest).toContain('>A new contribution</a> <span class="membership-label membership-contributed"');
    expect(rest).toContain('>Contributed</span>');
    // The subcampaign keeps its own leaves under its branch.
    const branch = rest?.split('>Subquestion</a>')[1] ?? '';
    expect(branch).toContain('>Subquestion background</a>');
    expect(branch).toContain('<li class="tree-paper tree-paper-compact"><div class="tree-paper-line">');
    expect(map.indexOf('>Background 1</a>')).toBeLessThan(map.indexOf('>Subquestion</a>'));
    const feed = body.split('id="cited-by"')[1]?.split('</section>')[0] ?? '';
    expect(feed).toContain('<p class="map-counts">7 papers: 6 included by the campaign, 1 contributed</p>');
    expect(feed).toMatch(/>A new contribution<\/a> <span class="membership-label membership-contributed"/);
    expect(feed).toMatch(/>Background 1<\/a> <span class="membership-label membership-included"[^>]*>Included by the campaign<\/span>/);
    expect(main.indexOf('id="campaign-summary"')).toBeLessThan(main.indexOf('id="campaign-charter"'));
    expect(main.indexOf('id="campaign-charter"')).toBeLessThan(main.indexOf('id="research-map"'));
    expect(main.indexOf('id="research-map"')).toBeLessThan(main.indexOf('id="cited-by"'));
    // The tree draws each subquestion as a branch with one leaf per paper and links it to the answer sheet.
    const tree = main.split('class="question-tree"')[1]?.split('</section>')[0] ?? '';
    expect(tree).toContain(
      '<span class="qt-root-title">Open gait research</span><span class="qt-root-count">6 papers on the main question</span>',
    );
    expect(tree).toContain(
      `<li class="qt-branch"><a href="#answer-${child}"><span class="qt-question">Subquestion</span><span class="qt-count">1 paper</span>`,
    );
    expect(tree.split('class="qt-branches"')[1]?.match(/<i class="qt-leaf"><\/i>/g)).toHaveLength(1);
    const sheet = main.split('id="answer-sheet"')[1]?.split('</section>')[0] ?? '';
    expect(sheet).toContain(`<li class="answer" id="answer-${child}"><span class="answer-number">Q1</span>`);
    expect(sheet).toContain(`<a href="#map-${child}">See it on the map</a>`);
    expect(map).toContain(`<li class="tree-item tree-depth-1" id="map-${child}">`);
    expect(main.indexOf('class="question-tree"')).toBeLessThan(main.indexOf('id="answer-sheet"'));
    expect(main.indexOf('id="answer-sheet"')).toBeLessThan(main.indexOf('id="research-map"'));
  });

  it('keeps the campaign page available without member previews and skips caching it', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_member_previews = () => ({ status: 503 });
    h.sb.rpc.campaign_member_papers = () => ({
      body: { papers: [{ ...catalogRow(ID_B, { title: 'Still listed' }), included_by: [ID_A], contributes_to: [] }] },
    });
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.text();
    expect(body).not.toContain('id="research-map"');
    expect(body).not.toContain('class="map-counts"');
    expect(body.split('id="cited-by"')[1]).toContain('>Still listed</a>');
  });

  it('shows the five most recently active subcampaigns in titles-only mode', async () => {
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
    expect(body).toContain('<section class="campaign-map titles-only" id="research-map"');
    expect(initial).toContain('<h2 id="campaign-map-title">Full map</h2>');
    expect(initial).toContain('<p class="tree-root tree-depth-0"><span class="tree-question">Open gait research</span></p>');
    expect(initial).toContain('data-tree-density');
    const feed = body.split('id="cited-by"')[1]?.split('</section>')[0];
    expect(feed).toContain(`<a class="scope-search-link" href="/?campaign=${ID_A}">Search papers that cite this campaign →</a>`);
    expect(body.split('<aside class="record reader-sidebar"')[1]).not.toContain('Search papers that cite this campaign');
    expect(initial).toContain('>Subcampaign 5</a>');
    expect(initial).not.toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('<summary>2 more subcampaigns</summary>');
    expect(collapsed).toContain('>Subcampaign 6</a>');
    expect(collapsed).toContain('>Subcampaign 7</a>');
  });

  it('draws each branch with its sub-branches and an answer panel', async () => {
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
    h.sb.rpc.campaign_directory_page = () => ({ body: { as_of: '2026-11-07T12:00:00Z', rows: [{ ...campaign, papers_24h: 0 }] } });
    h.sb.rpc.campaign_tree = () => ({ body: { rows, partial: true } });
    const body = await (await h.call('/campaigns')).text();
    expect(body).toContain('Open a campaign to explore more of its branch.');
    const tree = body.split(`id="campaign-${ID_A}"`)[1]?.split('</article>')[0] ?? '';
    const branches = tree.split('class="forest-branches"')[1]?.split('</ol>')[0] ?? '';
    const [firstBranch, secondBranch] = branches.split('</ul></li>');
    expect(firstBranch).toContain('>First branch</span>');
    expect(firstBranch).toContain('<span class="forest-branch-count" title="6 sub-branches">6</span>');
    expect(firstBranch?.match(/class="forest-sub"/g)).toHaveLength(3);
    expect(firstBranch).toContain('<li class="forest-sub-more">+3 more</li>');
    expect(secondBranch).toContain('>Second branch</span>');
    expect(secondBranch).toContain('>Shared subcampaign</a>');
    expect(tree).toContain('<p class="forest-stats">2 branches · 7 sub-branches</p>');
    const panels = tree.split('class="forest-panels"')[1] ?? '';
    expect(panels.match(/<section class="forest-panel">/g)).toHaveLength(3);
    expect(panels).toContain('Splits into: <a href="/p/' + '1'.repeat(64) + '">First branch item 1</a>');
    expect(panels).toContain(' and 2 more</p>');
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
      expect(body).not.toContain('id="campaign-charter"');
      expect(body).not.toContain('data-research-launch');
      expect(body).not.toContain('id="research-launch"');
    }
  });

  it('displays the latest signed campaign update and history while keeping the permanent campaign URL', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [campaign] });
    h.sb.rpc.campaign_catalog = () => ({ body: [] });
    h.sb.rpc.campaign_branch_papers = () => ({ body: { papers: [] } });
    h.sb.rpc.campaign_info = () => ({
      body: {
        id: ID_A,
        canonical_id: ID_A,
        canonical_title: 'Campaign: Root',
        is_canonical: true,
        parents: [],
        fields: [],
        children: [],
        latest_update: {
          id: ID_B,
          title: 'Tree rebuild 2',
          abstract: 'Dropped negative branch and added two new leaves.',
          accepted_at: '2026-12-20T12:00:00Z',
          proven_at: '2026-12-20T11:55:00Z',
          descriptors: ['https://archive.example/updates/2/.well-known/sci/archive.json'],
        },
        updates: [
          {
            id: ID_B,
            title: 'Tree rebuild 2',
            abstract: 'Dropped negative branch and added two new leaves.',
            accepted_at: '2026-12-20T12:00:00Z',
            proven_at: '2026-12-20T11:55:00Z',
          },
          {
            id: ID_C,
            title: 'Tree rebuild 1',
            abstract: 'Initial re-score after 3 papers.',
            accepted_at: '2026-12-19T12:00:00Z',
            proven_at: null,
          },
        ],
        update_count: 2,
      },
    });
    const body = await (await h.call(`/p/${ID_A}`)).text();
    expect(body).toContain('Latest campaign update');
    expect(body).toContain('Tree rebuild 2');
    expect(body).toContain('Dropped negative branch and added two new leaves.');
    expect(body).toContain(`href="/p/${ID_B}"`);
    expect(body).toContain(`href="/p/${ID_C}"`);
    expect(body).toContain(`href="/reader?sha=${ID_A}"`);
    expect(body).toContain('Update history (2 updates)');
    expect(body).toContain('Read latest update (README.md)');
    expect(body).toContain(`id="reader-app" class="reader" data-sci-mode="publication" data-sci-id="${ID_B}"`);
    expect(body).toContain('https://archive.example/updates/2/.well-known/sci/archive.json');
    // Contribution prompt still targets the permanent canonical campaign ID.
    expect(body).toContain(`sci:sha256:${ID_A}`);
  });
});
