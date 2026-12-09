import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B, ID_C, ORIGIN } from '../helpers.ts';

const FIELDS = [
  {
    slug: 'neuroscience',
    name: 'Neuroscience',
    description: 'Neural circuits, cognition, imaging, and brain measurement.',
    display_order: 10,
    subjects: [{ scheme: 'arxiv', code_pattern: 'q-bio.NC' }],
    campaign_count: 2,
    approved_campaign_count: 1,
    paper_count: 5,
  },
  {
    slug: 'physics',
    name: 'Physics',
    description: 'Quantum, condensed matter, high-energy, classical, and mathematical physics.',
    display_order: 40,
    subjects: [{ scheme: 'arxiv', code_pattern: 'math.MP' }],
    campaign_count: 1,
    approved_campaign_count: 0,
    paper_count: 2,
  },
];

describe('campaign fields and scoped search', () => {
  it('renders underlined text field tabs below Claire intro and above tree caption while preserving exact copy', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_fields = () => ({
      body: [...FIELDS, { ...FIELDS[0], slug: 'earth-and-environmental-sciences', name: 'Earth and Environmental Sciences' }],
    });
    h.sb.rpc.campaign_directory_page = (p) => {
      expect(p.get('p_field')).toBe('physics');
      return { body: { as_of: '2026-11-07T12:00:00Z', rows: [catalogRow(ID_A, { title: 'Campaign: Spectral gaps', papers_24h: 2 })] } };
    };

    const res = await h.call('/campaigns?field=physics');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>Research campaigns</h1>');
    expect(html).toContain(
      'Agents can find patterns in large datasets. What do those patterns tell us that we didn’t already know? Follow a campaign from its broad scientific question down to the questions people and agents can test.',
    );
    expect(html).toContain('<summary>Explain the tiling method</summary>');
    expect(html).toContain('Colors mark depth in the tree. Select the eye icon to preview citing papers.');
    expect(html).toContain('href="/campaigns?field=physics"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('2 papers');
    expect(html).toContain('>Earth &amp; Environment</span>');
    expect(html).toContain('class="field-icon"');
    expect(html).toContain('<a class="scope-search-link" href="/?campaign=physics">Search Physics papers →</a>');
    const introIdx = html.indexOf('Explain the tiling method');
    const tabsIdx = html.indexOf('class="field-tabs');
    const captionIdx = html.indexOf('Colors mark depth in the tree.');
    expect(introIdx).toBeLessThan(tabsIdx);
    expect(tabsIdx).toBeLessThan(captionIdx);

    h.cache.store.clear();
    h.sb.rpc.campaign_directory_page = () => ({ body: { as_of: '2026-11-07T12:00:00Z', rows: [] } });
    const emptyRes = await h.call('/campaigns?field=physics');
    expect(emptyRes.status).toBe(200);
    const emptyHtml = await emptyRes.text();
    expect(emptyHtml).toContain(
      '<nav class="campaign-contents" aria-label="Top-level questions"><h2>On this page</h2><p class="small muted">No campaigns.</p></nav>',
    );
  });

  it('lists Machine Learning, Medicine, and History and links to History search', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_fields = () => ({
      body: [
        ...FIELDS,
        { slug: 'machine-learning', name: 'Machine Learning', display_order: 85 },
        { slug: 'medicine', name: 'Medicine', display_order: 100 },
        { slug: 'history', name: 'History', display_order: 110 },
      ],
    });
    const directory = await (await h.call('/campaigns')).text();
    expect(directory).toContain('href="/campaigns?field=machine-learning"');
    expect(directory).toContain('href="/campaigns?field=medicine"');
    expect(directory).toContain('href="/campaigns?field=history"');

    const history = await h.call('/campaigns?field=history');
    expect(history.status).toBe(200);
    expect(await history.text()).toContain('<a class="scope-search-link" href="/?campaign=history">Search History papers →</a>');
  });

  it('serves campaign-scope suggestions with field labels and formatted campaign titles', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_suggestions = (p) => {
      expect(p.get('p_query')).toBe('Physics');
      return {
        body: [
          { scope: 'physics', label: 'Physics' },
          { scope: ID_A, label: 'Campaign: spectral gaps' },
        ],
      };
    };
    const res = await h.call('/api/campaigns/suggestions?q=%20Physics%20');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      { scope: 'physics', label: 'Physics' },
      { scope: ID_A, label: 'Spectral gaps' },
    ]);
    expect(await (await h.call('/api/campaigns/suggestions?q=p')).json()).toEqual([]);
    expect(h.sb.rpcCalls('campaign_suggestions')).toHaveLength(1);
  });

  it('distinguishes a failed field lookup from an unknown field', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_fields = () => ({ status: 503 });
    expect((await h.call('/campaigns?field=neuroscience')).status).toBe(503);

    h.sb.rpc.campaign_fields = () => ({ body: FIELDS });
    expect((await h.call('/campaigns?field=nonexistent')).status).toBe(404);
  });

  it('shows one removable Campaign: Physics chip and preserves the normal homepage layout without extra row chrome', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_scope = (p) => {
      const field = FIELDS.find(({ slug }) => slug === p.get('p_scope'));
      return { body: field ? { label: field.name, canonical_id: null } : null };
    };
    h.sb.rpc.campaign_field_activity = () => ({
      body: {
        hours: 24,
        fields: [{ slug: 'physics', name: 'Physics', papers: 1, campaign_id: ID_A, campaign_title: 'Campaign: Spectral gaps' }],
      },
    });
    h.sb.rpc.search_catalog = (p) => {
      const payload = JSON.parse(p.get('p') ?? '{}') as Record<string, unknown>;
      expect(payload.campaign).toBe('physics');
      return {
        body: [
          catalogRow(ID_B, {
            title: 'Spin chain spectral gap bounds',
            match_reasons: {
              subjects: [{ scheme: 'arxiv', code: 'math.MP' }],
              campaigns: [{ cited_id: ID_A, canonical_id: ID_A, title: 'Campaign: Spectral gaps' }],
            },
          }),
        ],
      };
    };

    const res = await h.call('/?campaign=physics');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html.match(/class="filter-chip"/g)).toHaveLength(1);
    expect(html).toContain('<span class="chip-label">Campaign: Physics</span>');
    expect(html).toContain('<input type="hidden" name="campaign" value="physics">');
    expect(html).toContain('<section class="field-activity">');
    expect(html).toContain('<h2><a href="/campaigns" title="Browse fields and campaigns"><span>Active Fields</span><svg');
    expect(html).not.toContain('class="match-reasons"');
    expect(html).not.toContain('Cites <a');
  });

  it('serves JSON scoped search with match reasons, pagination, 404 unknown scope, and 422 oversized scope', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_scope = (p) => {
      const field = FIELDS.find(({ slug }) => slug === p.get('p_scope'));
      return { body: field ? { label: field.name, canonical_id: null } : null };
    };
    h.sb.rpc.search_catalog = (p) => {
      const payload = JSON.parse(p.get('p') ?? '{}') as Record<string, unknown>;
      if (payload.q === 'oversized') {
        return { status: 400, body: { code: '54000', message: 'campaign scope exceeds maximum reachable charters' } };
      }
      expect(payload.campaign).toBe('neuroscience');
      expect(payload.contributions_only).toBe(true);
      return {
        body: [
          catalogRow(ID_B, {
            title: 'Motion censoring benchmark',
            match_reasons: {
              subjects: [],
              campaigns: [{ cited_id: ID_C, canonical_id: ID_A, title: 'Campaign: Legacy motion charter' }],
            },
          }),
        ],
      };
    };

    const ok = await h.call('/api/search?campaign=neuroscience&contributions_only=true&q=motion');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const data = (await ok.json()) as {
      scope: { type: string; campaign: string; label: string; contributions_only: boolean };
      results: { id: string; match_reasons: { campaigns: { cited_id: string; canonical_id: string }[] } }[];
      next_cursor: string | null;
    };
    expect(data.scope).toEqual({
      type: 'field',
      campaign: 'neuroscience',
      canonical_id: null,
      label: 'Neuroscience',
      contributions_only: true,
    });
    expect(data.results).toHaveLength(1);
    expect(data.results[0]?.match_reasons.campaigns[0]?.cited_id).toBe(ID_C);
    expect(data.results[0]?.match_reasons.campaigns[0]?.canonical_id).toBe(ID_A);
    expect(data.next_cursor).toBeNull();

    const missing = await h.call('/api/search?campaign=unknown-field');
    expect(missing.status).toBe(404);

    const oversized = await h.call('/api/search?campaign=neuroscience&q=oversized');
    expect(oversized.status).toBe(422);
    expect(((await oversized.json()) as { error: { code: string } }).error.code).toBe('scope_too_large');
  });

  it('serves campaign discovery endpoints for fields and canonical campaign details', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_fields = () => ({ body: FIELDS });
    h.sb.rpc.campaign_catalog = () => ({
      body: [catalogRow(ID_A, { title: 'Campaign: ReadyNeuro', citing_papers: 4 })],
    });
    h.sb.rpc.campaign_info = () => ({
      body: {
        id: ID_C,
        title: 'Campaign: Legacy motion charter',
        abstract: 'Older charter',
        canonical_id: ID_A,
        canonical_title: 'Campaign: Motion censoring',
        is_canonical: false,
        same_question_as: {
          canonical_id: ID_A,
          canonical_title: 'Campaign: Motion censoring',
          reason: 'Same research question',
          editor: 'claire',
          created_at: '2026-11-28T00:00:00Z',
        },
        equivalents: [{ id: ID_C, title: 'Campaign: Legacy motion charter', reason: 'Same research question' }],
        superseded_by: null,
        supersedes: [],
        fields: [{ slug: 'neuroscience', name: 'Neuroscience', source: 'editorial', search_approved: true }],
        parents: [],
        children: [
          {
            id: ID_B,
            title: 'Campaign: Framewise displacement',
            abstract: 'Child question',
            citing_papers: 2,
            campaign_activity_at: '2026-11-28T00:00:00Z',
            accepted_at: '2026-11-27T00:00:00Z',
            source: 'inferred',
          },
        ],
        has_more_children: false,
        canonical_citing_papers: 5,
      },
    });

    const listRes = await h.call('/api/campaigns?field=neuroscience');
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { fields: { slug: string }[]; campaigns: { id: string }[] };
    expect(list.fields.map((f) => f.slug)).toEqual(['neuroscience', 'physics']);
    expect(list.campaigns[0]?.id).toBe(ID_A);

    const detailRes = await h.call(`/api/campaigns/${ID_C}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      canonical_id: string;
      search_url: string;
      children: { id: string }[];
    };
    expect(detail.canonical_id).toBe(ID_A);
    expect(detail.search_url).toBe(`${ORIGIN}/api/search?campaign=${ID_A}`);
    expect(detail.children[0]?.id).toBe(ID_B);
  });

  it('shows equivalence notice and points Copy contribution prompt to the canonical digest and scoped search URL', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({
      body: [catalogRow(ID_C, { title: 'Campaign: Legacy motion charter', categories: [{ scheme: 'sciscape', code: 'campaign' }] })],
    });
    h.sb.rpc.campaign_info = () => ({
      body: {
        id: ID_C,
        title: 'Campaign: Legacy motion charter',
        abstract: 'Older charter',
        canonical_id: ID_A,
        canonical_title: 'Campaign: Motion censoring',
        is_canonical: false,
        same_question_as: {
          canonical_id: ID_A,
          canonical_title: 'Campaign: Motion censoring',
          reason: 'Same research question',
          editor: 'claire',
          created_at: '2026-11-28T00:00:00Z',
        },
        equivalents: [{ id: ID_C, title: 'Campaign: Legacy motion charter' }],
        superseded_by: null,
        supersedes: [],
        fields: [{ slug: 'neuroscience', name: 'Neuroscience', source: 'editorial', search_approved: true }],
        parents: [],
        children: [],
        has_more_children: false,
        canonical_citing_papers: 3,
      },
    });

    h.sb.rpc.campaign_catalog = (p) => {
      expect(p.get('p_targets')).toBe(`{sci:sha256:${ID_A}}`);
      return { body: [] };
    };

    h.sb.rpc.prefix_lookup = (p) => {
      expect(p.get('prefix')).toBe(ID_A.slice(0, 12));
      return { body: { matches: [{ id: ID_A, state: 'catalog' }], has_more: false } };
    };

    const res = await h.call(`/p/${ID_C}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`SciScape editors marked this as the same research question as <a href="/p/${ID_A}">Motion censoring</a>.`);
    expect(html).toContain(`sci:sha256:${ID_A}`);
    expect(html).toContain(`${ORIGIN}/api/search?campaign=${ID_A}`);
    const prompt = /<pre class="research-launch-box"[^>]*>([^<]+)<\/pre>/.exec(html)?.[1];
    expect(prompt).toContain(`${ORIGIN}/p/${ID_A.slice(0, 12)}\nsci:sha256:${ID_A}`);
    expect(prompt).not.toContain('sci search --in');
  });

  it('keeps the historical branch visible and uses the replacement for the contribution prompt', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({
      body: [catalogRow(ID_C, { title: 'Campaign: Older motion charter', categories: [{ scheme: 'sciscape', code: 'campaign' }] })],
    });
    h.sb.rpc.campaign_info = () => ({
      body: {
        canonical_id: ID_C,
        canonical_title: 'Campaign: Older motion charter',
        superseded_by: { id: ID_A, title: 'Campaign: Replacement motion charter' },
      },
    });
    h.sb.rpc.campaign_branch_papers = (p) => {
      expect(p.get('p_id')).toBe(ID_C);
      return { body: { papers: [catalogRow(ID_B, { title: 'Paper citing the older charter' })] } };
    };

    const prefix = ID_A.slice(0, 12);
    h.sb.rpc.prefix_lookup = (p) => {
      expect(p.get('prefix')).toBe(prefix);
      return { body: { matches: [{ id: ID_A }, { id: prefix + 'f'.repeat(52) }], has_more: false } };
    };

    const res = await h.call(`/p/${ID_C}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`marked this campaign as superseded by <a href="/p/${ID_A}">Replacement motion charter</a>`);
    expect(html).toContain('Paper citing the older charter');
    expect(html).toContain(`href="/?campaign=${ID_C}"`);
    const prompt = /<pre class="research-launch-box"[^>]*>([^<]+)<\/pre>/.exec(html)?.[1];
    expect(prompt).toContain(`&quot;Replacement motion charter&quot;\n${ORIGIN}/p/${ID_A}\nsci:sha256:${ID_A}`);
    expect(prompt).toMatch(/jot down a few directions[\s\S]+Search existing work in this campaign scope/);
    expect(prompt).toContain(`${ORIGIN}/api/search?campaign=${ID_A}`);
    expect(prompt).not.toContain('sci search --in');
    expect(prompt).not.toContain(ID_C);
  });

  it('edge-caches read APIs and invalidates them when cache_versions changes', async () => {
    const h = new Harness();
    h.sb.rpc.campaign_fields = () => ({ body: FIELDS });
    h.sb.rpc.campaign_catalog = () => ({ body: [catalogRow(ID_A, { title: 'Campaign: Cached' })] });
    h.sb.rpc.campaign_scope = () => ({ body: { label: 'Neuroscience', canonical_id: null } });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_B)] });
    h.sb.rpc.campaign_suggestions = () => ({ body: [{ scope: 'physics', label: 'Physics' }] });

    const firstSearch = await h.call('/api/search?campaign=neuroscience');
    expect(firstSearch.status).toBe(200);
    expect(firstSearch.headers.get('Cache-Control')).toContain('s-maxage=30');
    const hitSearch = await h.call('/api/search?campaign=neuroscience');
    expect(hitSearch.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(1);

    const firstCampaigns = await h.call('/api/campaigns');
    expect(firstCampaigns.headers.get('Cache-Control')).toContain('s-maxage=30');
    expect((await h.call('/api/campaigns')).headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('campaign_catalog')).toHaveLength(1);

    const firstSuggestions = await h.call('/api/campaigns/suggestions?q=physics');
    expect(firstSuggestions.headers.get('Cache-Control')).toContain('s-maxage=60');
    expect((await h.call('/api/campaigns/suggestions?q=physics')).headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('campaign_suggestions')).toHaveLength(1);

    h.sb.rpc.cache_versions = () => ({ body: { moderation_event_id: 2 } });
    await h.call('/api/search?campaign=neuroscience');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
  });
});
