import { describe, expect, it } from 'vitest';
import { catalogRow, Harness, ID_A, ID_B, ID_C, KEY_X } from '../helpers.ts';

function withState(h: Harness, states: Record<string, string>): void {
  h.sb.rpc.publication_page_state = (p) => {
    const id = p.get('id') ?? '';
    return { body: { id, state: states[id] ?? 'unknown' } };
  };
}

function catalogFor(h: Harness, rows: Record<string, unknown>[]): void {
  h.sb.catalog.publications = (p) => {
    const id = p.get('id') ?? '';
    if (id.startsWith('eq.')) return { body: rows.filter((r) => r.id === id.slice(3)) };
    if (id.startsWith('in.(')) {
      const ids = id.slice(4, -1).split(',');
      return { body: rows.filter((r) => ids.includes(r.id as string)).map((r) => ({ id: r.id, title: r.title })) };
    }
    return { body: rows };
  };
}

describe('Discovery ratings', () => {
  it('shows only the primary assessment above paper access with escaped, expandable reasons', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A)]);
    h.sb.catalog.ratings = (p) => {
      expect(Object.fromEntries(p)).toEqual({
        publication_id: `eq.${ID_A}`,
        rubric: 'eq.discovery/0.1',
        model: 'eq.gpt-6.2-sol',
        key_x: 'eq.Q1ZMBEXfondCQSLOWMsR80KwlxTVriAeNdEYJ4fGTuY',
        select: 'assessment',
        limit: '1',
      });
      const scores = Object.fromEntries(
        ['consequence', 'surprise', 'leverage', 'insight', 'wow'].map((label, score) => [
          label,
          { score, reason: '<script>test</script>' },
        ]),
      );
      return { body: [{ assessment: { scores } }] };
    };
    const body = await (await h.call(`/p/${ID_A}`)).text();
    expect(body).toContain('Rated by GPT-6.2 Sol');
    expect(body.indexOf('Rated by')).toBeLessThan(body.indexOf('Access paper'));
    expect(body.match(/<details name="discovery">/g)).toHaveLength(5);
    expect(body.match(/<i class="filled">/g)).toHaveLength(10);
    expect(body).toContain('0<span class="sr-only"> out of 4');
    expect(body).toContain('&lt;script&gt;test&lt;/script&gt;');
  });

  it.each([[], [{ assessment: { scores: {} } }]])('omits missing or malformed scores without losing paper access', async (...rows) => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A)]);
    h.sb.catalog.ratings = () => ({ body: rows });
    const response = await h.call(`/p/${ID_A}`);
    const body = await response.text();
    expect(body).not.toContain('Rated by');
    expect(body).toContain('Access paper');
    if (rows.length) expect(response.headers.get('cache-control')).toContain('no-store');
  });
});

describe('/p/{id} states', () => {
  it('catalog entry: 200 with metadata, citations, canonical, JSON-LD, no noindex', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog', [ID_B]: 'catalog', [ID_C]: 'lookup_only', ['d'.repeat(64)]: 'blocked' });
    catalogFor(h, [
      catalogRow(ID_A, { title: 'Decoding paper', keywords: ['spikes', 'decoding'] }),
      catalogRow(ID_B, { title: 'Cited target' }),
    ]);
    h.sb.catalog.citations = (p) => {
      if (p.get('source_id') === `eq.${ID_A}`) {
        return {
          body: [
            { position: 0, target: `sci:sha256:${ID_B}`, relations: ['supports'], reason: 'Replicates' },
            { position: 1, target: `sci:sha256:${ID_C}`, relations: null, reason: null },
            { position: 2, target: `sci:sha256:${'d'.repeat(64)}`, relations: null, reason: null },
            { position: 3, target: `sci:sha256:${'e'.repeat(64)}`, relations: null, reason: null },
            { position: 4, target: 'doi:10.1000/XYZ', relations: null, reason: null },
            { position: 5, target: 'https://example.org/paper', relations: null, reason: null },
          ],
        };
      }
      return { body: [{ source_id: ID_B, position: 0, relations: ['uses'], reason: null }] };
    };
    h.sb.catalog.citation_counts = () => ({ body: [{ count: 1 }] });
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    const body = await res.text();
    expect(body).toContain('<h1>Decoding paper</h1>');
    expect(body).toContain(`href="/pdf/${ID_A}"`);
    expect(body.indexOf('<h2>Access paper')).toBeLessThan(body.indexOf('data-reader-sidebar'));
    expect(body).toContain('An abstract about neural decoding.');
    expect(body).toContain('spikes · decoding');
    expect(body).toContain(`<link rel="canonical" href="https://sciscape.test/p/${ID_A}">`);
    expect(body).toContain('application/ld+json');
    expect(body).toContain('<meta property="og:type" content="article">');
    expect(body).toContain('<meta property="og:title" content="Decoding paper">');
    expect(body).toContain('<meta property="og:description" content="An abstract about neural decoding.');
    expect(body).toContain(`<meta property="og:url" content="https://sciscape.test/p/${ID_A}">`);
    expect(body).toContain('<meta name="twitter:card" content="summary">');
    expect(body).toContain('<meta property="og:site_name" content="sciscape">');
    expect(body).not.toContain('Catalog data');
    expect(body).not.toContain('Publication record');
    expect(body).not.toContain('Public catalog entries on sciscape.');
    expect(body).toContain(KEY_X);
    expect(body).toContain('lab.example');
    expect(body).toContain('<span class="pub-date" data-publication-time></span>');
    expect(body).toContain(`data-copy-url="https://sciscape.test/p/${ID_A}"`);
    expect(body).toContain('<a class="citation-count" href="#cited-by"');
    // Catalog target linked by title; lookup-only to the reader; blocked unavailable; unknown as text.
    expect(body).toContain(`<a href="/p/${ID_B}">Cited target</a>`);
    expect(body).toContain(`href="/reader?sha=${ID_C}"`);
    expect(body).toMatch(new RegExp(`sci:sha256:${'d'.repeat(64)}</span> <span class="muted">unavailable`));
    expect(body).not.toContain(`href="/p/${'d'.repeat(64)}"`);
    expect(body).toMatch(new RegExp(`sci:sha256:${'e'.repeat(64)}</span> <span class="muted">not known`));
    expect(body).toContain('href="https://doi.org/10.1000/XYZ"');
    expect(body).toContain('href="https://example.org/paper" rel="nofollow ugc noopener noreferrer"');
    // Incoming citations and reader hook.
    expect(body).toContain('id="cited-by"');
    expect(body).toContain('data-sci-mode="publication"');
    expect(body).toContain('/assets/reader.js');
    // No README content in server HTML.
    expect(body).not.toContain('README');
  });

  it('catalog page paginates incoming citations with crawlable links (continuations noindex)', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A)]);
    const sources = Array.from({ length: 51 }, (_, i) => i.toString(16).padStart(64, '0'));
    h.sb.catalog.citations = (p) =>
      p.get('source_id') ? { body: [] } : { body: sources.map((s) => ({ source_id: s, position: 0, relations: null, reason: null })) };
    const res = await h.call(`/p/${ID_A}`);
    const body = await res.text();
    expect(body).toContain(`/p/${ID_A}?in_after=${sources[49]}.0#cited-by`);
    const next = await h.call(`/p/${ID_A}?in_after=${sources[49]}.0`);
    expect(next.status).toBe(200);
    expect(next.headers.get('X-Robots-Tag')).toBe('noindex');
    const bad = await h.call(`/p/${ID_A}?in_after=zz`);
    expect(bad.status).toBe(400);
  });

  it('registered outside the catalog: 302 to the reader with noindex', async () => {
    const h = new Harness();
    withState(h, { [ID_C]: 'lookup_only' });
    const res = await h.call(`/p/${ID_C}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/reader?sha=${ID_C}`);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('unknown: 404 with a reader link and archive form', async () => {
    const h = new Harness();
    withState(h, {});
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toContain(`href="/reader?sha=${ID_A}"`);
    expect(body).toContain('action="/reader"');
    expect(body).toContain('name="archive" type="text"');
    expect(body).toContain('Archive domain, repository, or descriptor URL');
    expect(body).not.toContain('pattern="https://.*"');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('blocked: 410 without metadata or source links', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'blocked' });
    catalogFor(h, [catalogRow(ID_A, { title: 'Secret title' })]);
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(410);
    const body = await res.text();
    expect(body).not.toContain('Secret title');
    expect(body).not.toContain('archive.example');
    expect(body).not.toContain('og:');
    expect(h.sb.catalogCalls('publications')).toHaveLength(0);
  });

  it('database failure: 503 and no reader fallback', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ status: 500, body: { message: 'boom' } });
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(503);
    expect(res.headers.get('Location')).toBeNull();
    expect(await res.text()).not.toContain('/reader?sha=');
  });

  it('moderation state unavailable (cache_versions failure): 503 even with a cached page', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A)]);
    expect((await h.call(`/p/${ID_A}`)).status).toBe(200);
    expect(h.cache.store.size).toBeGreaterThan(0);
    h.sb.rpc.cache_versions = () => new Error('network down');
    expect((await h.call(`/p/${ID_A}`)).status).toBe(503);
  });

  it('a moderation change invalidates cached pages', async () => {
    const h = new Harness();
    const states: Record<string, string> = { [ID_A]: 'catalog' };
    withState(h, states);
    catalogFor(h, [catalogRow(ID_A, { title: 'Soon blocked' })]);
    expect(await (await h.call(`/p/${ID_A}`)).text()).toContain('Soon blocked');
    expect(h.sb.rpcCalls('publication_page_state')).toHaveLength(1);
    const hit = await h.call(`/p/${ID_A}`);
    expect(hit.headers.get('X-Sciscape-Cache')).toBe('hit');
    // Cache hits skip publication_page_state until cache_versions changes.
    expect(h.sb.rpcCalls('publication_page_state')).toHaveLength(1);
    states[ID_A] = 'blocked';
    h.sb.rpc.cache_versions = () => ({
      body: { moderation_event_id: 2, latest_admission_at: null, latest_revocation_at: null, latest_claim_check_at: null },
    });
    const after = await h.call(`/p/${ID_A}`);
    expect(after.status).toBe(410);
    expect(await after.text()).not.toContain('Soon blocked');
  });

  it('batches non-catalog citation target state lookups and embeds descriptors for the reader', async () => {
    const h = new Harness();
    const blockedId = 'd'.repeat(64);
    const unknownId = 'e'.repeat(64);
    withState(h, { [ID_A]: 'catalog' });
    h.sb.rpc.publication_page_states = (p) => {
      const ids = JSON.parse(p.get('ids') ?? '[]') as string[];
      expect(ids).toEqual([ID_C, blockedId, unknownId]);
      return { body: { [ID_C]: 'lookup_only', [blockedId]: 'blocked', [unknownId]: 'unknown' } };
    };
    catalogFor(h, [catalogRow(ID_A, { descriptors: ['https://archive.example/.well-known/sci/archive.json'] })]);
    h.sb.catalog.citations = (p) =>
      p.get('source_id') === `eq.${ID_A}`
        ? {
            body: [
              { position: 0, target: `sci:sha256:${ID_C}`, relations: null, reason: null },
              { position: 1, target: `sci:sha256:${blockedId}`, relations: null, reason: null },
              { position: 2, target: `sci:sha256:${unknownId}`, relations: null, reason: null },
            ],
          }
        : { body: [] };
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`href="/reader?sha=${ID_C}"`);
    expect(body).toContain('data-sci-descriptors="');
    expect(h.sb.rpcCalls('publication_page_states')).toHaveLength(1);
    // Only the page itself called single-ID publication_page_state; targets used the batch RPC.
    expect(h.sb.rpcCalls('publication_page_state')).toHaveLength(1);
  });

  it('rejects malformed path values with 400', async () => {
    const h = new Harness();
    for (const value of ['ABC'.repeat(5), `${'a'.repeat(64)}0`, 'sha256:abc', 'abc', 'zzzzzzzzzzzzzzzz', '%41%41']) {
      const res = await h.call(`/p/${value}`);
      expect(res.status, value).toBe(400);
    }
    const short = await (await h.call('/p/abcdef')).text();
    expect(short).toContain('/?prefix=abcdef');
  });

  it('only GET and HEAD', async () => {
    const h = new Harness();
    withState(h, {});
    expect((await h.call(`/p/${ID_A}`, { method: 'POST' })).status).toBe(405);
    const head = await h.call(`/p/${ID_A}`, { method: 'HEAD' });
    expect(head.status).toBe(404);
    expect(await head.text()).toBe('');
  });
});

describe('/p/{prefix}', () => {
  const prefix = 'a'.repeat(12);

  it('one match: 302 with noindex and no-store', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A, state: 'catalog', title: 'T' }], has_more: false } });
    const res = await h.call(`/p/${prefix}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/p/${ID_A}`);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.sb.rpcCalls('prefix_lookup')[0]?.url.searchParams.get('prefix')).toBe(prefix);
  });

  it('several matches: 200 selection page with full-hash links, never auto-selected', async () => {
    const h = new Harness();
    const other = `${'a'.repeat(12)}${'f'.repeat(52)}`;
    h.sb.rpc.prefix_lookup = () => ({
      body: {
        matches: [
          { id: ID_A, state: 'catalog', title: '<b>Catalog</b>' },
          { id: other, state: 'lookup_only', title: null },
        ],
        has_more: false,
      },
    });
    const res = await h.call(`/p/${prefix}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain(`href="/p/${ID_A}"`);
    expect(body).toContain(`href="/p/${other}"`);
    expect(body).toContain('&lt;b&gt;Catalog&lt;/b&gt;');
    expect(body).toContain('Registered outside the catalog');
  });

  it('more than 20 matches asks for a longer prefix', async () => {
    const h = new Harness();
    const matches = Array.from({ length: 20 }, (_, i) => ({
      id: `${prefix}${i.toString(16).padStart(52, '0')}`,
      state: 'catalog',
      title: 't',
    }));
    h.sb.rpc.prefix_lookup = () => ({ body: { matches, has_more: true } });
    const body = await (await h.call(`/p/${prefix}`)).text();
    expect(body).toContain('Use a longer prefix');
    expect(body.match(/class="mono" href="\/p\//g)).toHaveLength(20);
  });

  it('a single match with has_more is still a selection page', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A, state: 'catalog', title: 'T' }], has_more: true } });
    expect((await h.call(`/p/${prefix}`)).status).toBe(200);
  });

  it('no match: 404; lookup failure: 503 (both noindex, no-store)', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [], has_more: false } });
    const none = await h.call(`/p/${prefix}`);
    expect(none.status).toBe(404);
    expect(none.headers.get('X-Robots-Tag')).toBe('noindex');
    h.sb.rpc.prefix_lookup = () => ({ status: 503, body: {} });
    const failed = await h.call(`/p/${prefix}`);
    expect(failed.status).toBe(503);
    expect(failed.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(failed.headers.get('Cache-Control')).toBe('no-store');
  });

  it('63-character prefix uses the prefix route; 64 uses the exact route', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [], has_more: false } });
    withState(h, {});
    await h.call(`/p/${'a'.repeat(63)}`);
    expect(h.sb.rpcCalls('prefix_lookup')).toHaveLength(1);
    await h.call(`/p/${'a'.repeat(64)}`);
    expect(h.sb.rpcCalls('prefix_lookup')).toHaveLength(1);
    expect(h.sb.rpcCalls('publication_page_state')).toHaveLength(1);
  });
});

describe('/pdf publication viewer', () => {
  it('serves a catalog-only viewer with a scoped blob frame policy', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A, { title: '<test>', descriptors: ['https://archive.example/sci.json'] })]);
    const res = await h.call(`/pdf/${ID_A}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-src blob:; worker-src 'self'");
    const body = await res.text();
    expect(body).toContain('&lt;test&gt;');
    expect(body).toContain('/assets/pdf.js');
    expect(body).toContain('https://archive.example/sci.json');
    const head = await h.call(`/pdf/${ID_A}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });
  it('includes domain and hosted accounts with their publisher names and verification status', async () => {
    const h = new Harness();
    const domain = { type: 'domain', id: 'lab.example' };
    const github = { type: 'github', id: 'research-lab' };
    const huggingface = { type: 'huggingface', id: 'Research-Lab' };
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [
      catalogRow(ID_A, {
        admission_accounts: [domain, github, huggingface, { type: 'other', id: 'lab' }],
        current_accounts: [domain, github],
        publisher_names: [{ account: github, name: 'Research & Development' }],
      }),
    ]);
    const body = await (await h.call(`/pdf/${ID_A}`)).text();
    expect(body).toContain(
      JSON.stringify([
        { domain: domain.id, status: 'current' },
        { ...github, name: 'Research & Development', status: 'current' },
        { ...huggingface, status: 'at-admission' },
      ])
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;'),
    );
  });
  it.each([
    ['unknown', 404],
    ['lookup_only', 404],
    ['blocked', 410],
  ])('handles %s', async (state, code) => {
    const h = new Harness();
    withState(h, { [ID_A]: String(state) });
    expect((await h.call(`/pdf/${ID_A}`)).status).toBe(code);
    expect(h.sb.catalogCalls('publications')).toHaveLength(0);
  });
  it('rejects malformed IDs and reports a catalog outage', async () => {
    const h = new Harness();
    expect((await h.call('/pdf/short')).status).toBe(400);
    h.sb.rpc.publication_page_state = () => ({ status: 502 });
    expect((await h.call(`/pdf/${ID_A}`)).status).toBe(503);
  });
  it('resolves unique and ambiguous prefixes in the PDF route', async () => {
    const h = new Harness();
    const prefix = ID_A.slice(0, 12);
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }], has_more: false } });
    expect((await h.call(`/pdf/${prefix}`)).headers.get('Location')).toBe(`/pdf/${ID_A}`);
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }, { id: prefix + 'c'.repeat(52) }], has_more: false } });
    expect(await (await h.call(`/pdf/${prefix}`)).text()).toContain(`href="/pdf/${ID_A}"`);
  });
});

describe('Paper page header', () => {
  it('opens like an article preview: type, title, actions, abstract and a citation', async () => {
    const h = new Harness();
    withState(h, { [ID_A]: 'catalog' });
    catalogFor(h, [catalogRow(ID_A, { title: 'A signed result', abstract: 'What we found.', proven_at: '2026-11-06T15:00:00Z' })]);
    const body = await (await h.call(`/p/${ID_A}`)).text();
    const head = body.split('class="publication-heading article-head"')[1]?.split('</div>\n')[0] ?? '';
    expect(head).toContain('<span class="article-type">Research paper</span>');
    expect(head).toContain(`<span class="mono">sci:${ID_A.slice(0, 12)}</span>`);
    expect(head).toContain('<h1>A signed result</h1>');
    expect(body).toContain(`<a class="article-action article-action-primary" href="/pdf/${ID_A}">View PDF</a>`);
    expect(body).toContain('<h2 id="abstract-title">Abstract</h2><p class="abstract">What we found.</p>');
    expect(body).toContain(
      `<p class="article-cite-text">A signed result. <span class="wordmark">sciscape</span>, 2026. sci:sha256:${ID_A}</p>`,
    );
    expect(body).toContain('<body data-page="publication" data-menu>');
  });
});
