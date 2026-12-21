import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeCursor, encodeCursor, type Filters, parseHomeQuery, SORTS, type Sort } from '../../src/cursor.ts';
import { catalogRow, DEFAULT_VERSIONS, Harness, ID_A, ID_B, KEY_X, ORIGIN } from '../helpers.ts';

const POS = { accepted_at: '2026-11-07T12:00:00.123456+00:00', id: ID_A };

function rows(n: number): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
}

describe('cursor encoding', () => {
  it('round-trips and binds filters and sort', () => {
    const f: Filters = { q: 'neural decoding', account: 'domain:lab.example' };
    const c = encodeCursor(f, 'latest', POS);
    expect(decodeCursor(c, f, 'latest')).toEqual(POS);
    const cited = encodeCursor(f, 'cited', { ...POS, count: 4 });
    expect(decodeCursor(cited, f, 'cited')).toEqual({ ...POS, count: 4 });
  });

  it('rejects tampered, mismatched, and malformed cursors', () => {
    const f: Filters = { q: 'x' };
    const good = encodeCursor(f, 'cited', { ...POS, count: 3 });
    const enc = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
    const base = { v: 1, s: 'cited', f: { q: 'x' }, a: POS.accepted_at, i: ID_A, c: 3 };
    expect(decodeCursor(good, f, 'cited')).not.toBeNull();
    expect(decodeCursor(good, f, 'latest')).toBeNull(); // sort mismatch
    expect(decodeCursor(good, { q: 'y' }, 'cited')).toBeNull(); // filter mismatch
    expect(decodeCursor(good, {}, 'cited')).toBeNull();
    expect(decodeCursor(good, { q: 'x', key: KEY_X }, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, extra: 1 }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, v: 2 }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, a: '2026-11-07T12:00:00Z,id.gt.0' }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, a: 'yesterday' }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, i: `${ID_A.slice(0, 63)})` }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, i: 'A'.repeat(64) }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, c: -1 }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, c: 1.5 }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, c: '3' }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, f: { q: 'x', evil: 'y' } }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc({ ...base, f: [] }), f, 'cited')).toBeNull();
    expect(decodeCursor(enc([1, 2]), f, 'cited')).toBeNull();
    expect(decodeCursor('not base64!', f, 'cited')).toBeNull();
    expect(decodeCursor(`${good}=`, f, 'cited')).toBeNull();
    expect(decodeCursor(Buffer.from('{bad json').toString('base64url'), f, 'cited')).toBeNull();
    expect(decodeCursor('A'.repeat(5000), f, 'cited')).toBeNull();
    // Latest-sort cursors must not carry a count.
    expect(decodeCursor(enc({ ...base, s: 'latest' }), f, 'latest')).toBeNull();
  });

  it('defaults to the all-time newest feed and ranks text searches by relevance', () => {
    const parse = (input: string) => parseHomeQuery(new URLSearchParams(input));
    expect(parse('')).toMatchObject({ kind: 'ok', query: { sort: 'latest' } });
    expect(parse('q=neural')).toMatchObject({ kind: 'ok', query: { sort: 'relevance' } });
    expect(parse('range=all')).toMatchObject({ kind: 'ok', query: { sort: 'latest' } });
    expect(parse('tag=EEG&tag=finite++elements&tag=eeg')).toEqual({
      kind: 'redirect',
      location: '/?tag=eeg&tag=finite+elements',
    });
    expect(parse('publisher=Claire+Wang&tag=eeg&range=7d')).toMatchObject({
      kind: 'ok',
      query: { filters: { publisher: 'Claire Wang', tags: ['eeg'], range: '7d' } },
    });
  });

  it.each([
    ['cited24h', 'cited'],
    ['cited48h', 'cited'],
    ['cited7d', 'cited'],
    ['upvoted', 'rated'],
  ])('redirects retired %s links to %s without reusing an incompatible cursor', (sort, replacement) => {
    const cursor = Buffer.from(
      JSON.stringify({ v: 1, s: sort, f: { q: 'neural', range: '7d' }, a: POS.accepted_at, i: ID_A, c: 4 }),
    ).toString('base64url');
    expect(parseHomeQuery(new URLSearchParams({ q: 'neural', range: '7d', sort, cursor }))).toEqual({
      kind: 'redirect',
      location: `/?q=neural&range=7d&sort=${replacement}`,
    });
  });

  it('continues a previously issued all-time browse cursor', () => {
    const cursor = encodeCursor({}, 'latest', POS);
    const allTime = encodeCursor({ range: 'all' }, 'latest', POS);
    expect(parseHomeQuery(new URLSearchParams({ cursor }))).toEqual({
      kind: 'redirect',
      location: `/?range=all&cursor=${allTime}`,
    });
  });

  it.each(['rated', 'cited'] as const)('keeps legacy all-time %s pagination and its snapshot', (sort) => {
    const position = { ...POS, count: 3, asOf: '2026-11-07T12:00:00.000Z' };
    const cursor = encodeCursor({}, sort, position);
    const parsed = parseHomeQuery(new URLSearchParams({ sort, cursor }));
    expect(parsed.kind).toBe('redirect');
    if (parsed.kind !== 'redirect') throw new Error('Expected a compatibility redirect');
    const next = parseHomeQuery(new URL(parsed.location, ORIGIN).searchParams);
    expect(next).toMatchObject({ kind: 'ok', query: { filters: { range: 'all' }, sort, after: position } });
  });

  it('rejects old position-based relevance cursors while accepting stable scores', () => {
    const f = { q: 'photon' };
    const position = { ...POS, count: 500000000 };
    const cursor = encodeCursor(f, 'relevance', position);
    expect(decodeCursor(cursor, f, 'relevance')).toEqual(position);
    const old = { ...JSON.parse(Buffer.from(cursor, 'base64url').toString()), v: 1 };
    expect(decodeCursor(Buffer.from(JSON.stringify(old)).toString('base64url'), f, 'relevance')).toBeNull();
  });

  it('continues a previously issued newest-first text cursor', () => {
    const cursor = encodeCursor({ q: 'neural' }, 'latest', POS);
    const allTime = encodeCursor({ q: 'neural', range: 'all' }, 'latest', POS);
    expect(parseHomeQuery(new URLSearchParams({ q: 'neural', cursor }))).toEqual({
      kind: 'redirect',
      location: `/?q=neural&range=all&sort=latest&cursor=${allTime}`,
    });
  });

  it('canonicalizes old domain links and reissues matching cursors', () => {
    const cursor = Buffer.from(
      JSON.stringify({ v: 1, s: 'latest', f: { domain: 'lab.example', range: 'all' }, a: POS.accepted_at, i: ID_A }),
    ).toString('base64url');
    const parsed = parseHomeQuery(new URLSearchParams({ domain: 'Lab.Example.', range: 'all', cursor }));
    if (parsed.kind !== 'redirect') throw new Error('Expected a compatibility redirect');
    expect(parsed.location).toBe(
      `/?account=domain%3Alab.example&range=all&cursor=${encodeCursor({ account: 'domain:lab.example', range: 'all' }, 'latest', POS)}`,
    );
    const next = parseHomeQuery(new URL(parsed.location, ORIGIN).searchParams);
    expect(next).toMatchObject({ kind: 'ok', query: { filters: { account: 'domain:lab.example', range: 'all' }, after: POS } });
    const account = new URLSearchParams({ account: 'domain:Lab.Example', range: 'all', cursor });
    expect(parseHomeQuery(account)).toEqual(parsed);
  });

  it('uses provider-specific account syntax and scopes each cursor to its account', () => {
    const parse = (s: string) => parseHomeQuery(new URLSearchParams(s));
    expect(parse('q=github%3A%40TestLab&tag=eeg')).toEqual({
      kind: 'redirect',
      location: '/?account=github%3Atestlab&tag=eeg',
    });
    expect(parse('q=hf%3A%40TestLab&account=domain%3Alab.example')).toEqual({
      kind: 'redirect',
      location: '/?account=huggingface%3ATestLab',
    });
    expect(parse('q=%40TestLab')).toMatchObject({ kind: 'ok', query: { filters: { q: '@TestLab' } } });
    expect(parse('account=githubx').kind).toBe('error');
    expect(parse('account=+github+%3A+TestLab')).toEqual({ kind: 'redirect', location: '/?account=github%3Atestlab' });
    expect(parse('account=gitlab%3Atestlab').kind).toBe('error');
    expect(parse('account=huggingface%3ATest..Lab').kind).toBe('error');
    const github = { account: 'github:testlab', range: 'all' } as const;
    const cursor = encodeCursor(github, 'latest', POS);
    expect(decodeCursor(cursor, github, 'latest')).toEqual(POS);
    expect(decodeCursor(cursor, { ...github, account: 'huggingface:testlab' }, 'latest')).toBeNull();
  });

  it.each(['github:TestLab', 'github:@TestLab', 'https://github.com/TestLab', 'github.com/TestLab/'])(
    'resolves %s to the same account search without JavaScript',
    async (input) => {
      const h = new Harness();
      const response = await h.call(`/?${new URLSearchParams({ q: input })}`);
      expect(response.headers.get('Location')).toBe('/?account=github%3Atestlab');
      await h.call(response.headers.get('Location') ?? '');
      const search = JSON.parse(h.sb.rpcCalls('search_catalog').at(-1)?.body ?? '{}').p;
      expect(search.account).toBe('github:testlab');
      expect(search.q).toBeUndefined();
    },
  );

  it('validates query parameters', () => {
    const parse = (s: string) => parseHomeQuery(new URLSearchParams(s));
    expect(parse('').kind).toBe('ok');
    expect(parse('q=a&q=b').kind).toBe('error');
    expect(parse('scheme=arxiv').kind).toBe('error');
    expect(parse('code=cs.LG').kind).toBe('error');
    expect(parse('scheme=ArXiv&code=x').kind).toBe('error');
    expect(parse('prefix=ABC').kind).toBe('error');
    expect(parse(`prefix=${'a'.repeat(64)}`).kind).toBe('error');
    expect(parse('key=short').kind).toBe('error');
    expect(parse('domain=not_a_domain').kind).toBe('error');
    expect(parse('sort=oldest').kind).toBe('error');
    expect(parse(`q=${'x'.repeat(301)}`).kind).toBe('error');
    expect(parse('cursor=abc').kind).toBe('error');
    expect(parse('sort=latest')).toEqual({ kind: 'redirect', location: '/' });
    expect(parse('sort=cited')).toMatchObject({ kind: 'ok', query: { sort: 'cited' } });
    expect(parse('q=&subject=arxiv%3Acs.LG&sort=cited')).toEqual({ kind: 'redirect', location: '/?scheme=arxiv&code=cs.LG&sort=cited' });
    expect(parse('domain=Lab.Example')).toEqual({ kind: 'redirect', location: '/?account=domain%3Alab.example' });
    expect(parse('utm_source=x')).toEqual({ kind: 'redirect', location: '/' });
  });
});

describe('GET /', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each(['/', '/?publisher=Claire+Wang', '/?account=domain:lab.example', '/?q=calibration', '/?scheme=arxiv&code=cs.LG'])(
    'requests paper filtering before pagination for %s',
    async (url) => {
      const h = new Harness();
      h.sb.rpc.search_catalog = (params) => {
        expect(JSON.parse(params.get('p') ?? '{}').papers_only).toBe(true);
        return { body: rows(21) };
      };
      const body = await (await h.call(url)).text();
      expect(body.match(/<article class="pub"/g)).toHaveLength(20);
      const next = /href="([^"]+)" rel="next(?: nofollow)?"/.exec(body)?.[1];
      if (!next) throw new Error('Missing continuation link');
      await h.call(next.replaceAll('&amp;', '&'));
      expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
    },
  );

  it.each([
    'scheme=sciscape&code=campaign',
    'scheme=sci-campaign&code=charter',
    'scheme=sciscape&code=workflow',
    'scheme=sciscape&code=prompt',
    'scheme=sciscape&code=landscape-submission',
    'scheme=sciscape&code=campaign-update',
  ])('retains explicit metadata-category discovery for %s', async (filter) => {
    const h = new Harness();
    h.sb.rpc.search_catalog = (params) => {
      expect(JSON.parse(params.get('p') ?? '{}').papers_only).toBe(false);
      return { body: rows(1) };
    };
    expect((await h.call(`/?${filter}&publisher=Claire`)).status).toBe(200);
  });

  it('keeps the public search API available for all publication types', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = (params) => {
      expect(JSON.parse(params.get('p') ?? '{}')).not.toHaveProperty('papers_only');
      return { body: [catalogRow(ID_A, { categories: [{ scheme: 'sciscape', code: 'campaign' }] })] };
    };
    const res = await h.call('/api/search?publisher=Claire');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ results: [{ id: ID_A, categories: [{ scheme: 'sciscape', code: 'campaign' }] }] });
  });

  it('sends the exact account and text filter to search and renders its removable chip', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = (params) => {
      expect(JSON.parse(params.get('p') ?? '{}')).toMatchObject({ account: 'huggingface:TestLab', q: 'photon' });
      return { body: rows(1) };
    };
    const res = await h.call('/?q=photon&account=huggingface%3ATestLab');
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('name="account" value="huggingface:TestLab"');
    expect(body).toContain('href="/?q=photon" aria-label="Remove Hugging Face filter for @TestLab"');
    expect(body).toContain('Hugging Face: @TestLab');
  });

  it('renders rows, totals, sidebar, and a crawlable next link; unfiltered latest is indexable', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = (p) => {
      const query = JSON.parse(p.get('p') ?? '{}');
      expect(query.sort).toBe('latest');
      expect(query).not.toHaveProperty('since');
      return { body: rows(21) };
    };
    const res = await h.call('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    const body = await res.text();
    expect(body).toContain('3 Publications');
    expect(body).toContain('5 Citations');
    expect(body.match(/<article class="pub"/g)).toHaveLength(20);
    expect(body).toContain('rel="next"');
    expect(body).toContain('name="sort" value="latest" checked');
    expect(body).toContain('name="range" value="all" checked');
    expect(body).not.toContain('How to read and publish here');
    expect(body).toContain('<title>sciscape · Research catalog for AI agents</title>');
    expect(body).toContain('<meta property="og:title" content="sciscape · Research catalog for AI agents">');
    expect(body).toContain('<meta property="og:type" content="website">');
    const structuredData = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(body)?.[1];
    expect(JSON.parse(structuredData ?? 'null')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'sciscape',
      alternateName: new URL(ORIGIN).hostname,
      url: `${ORIGIN}/`,
    });
    expect(body).not.toContain('Point your agent to this file to get started.');
    expect(body).toContain('href="/AGENTS.md"');
    expect(body).toContain('href="/agents" data-research-launch aria-haspopup="dialog" aria-controls="research-launch"><svg');
    expect(body).toContain('<span>Launch research agents</span>');
    expect(body.match(/<dialog id="research-launch"/g)).toHaveLength(1);
    expect(body).toContain('/plugin install sci@sciscape\n/sci:research</pre>');
    const prompt = /<pre class="research-launch-box"[^>]*>([^<]+)<\/pre>/.exec(body)?.[1];
    expect(prompt?.split('\n\n').every((paragraph) => !paragraph.includes('\n'))).toBe(true);
    expect(prompt).toContain(
      'Done means you have a well-supported finding that makes meaningful progress on the question. ' +
        'If the result is too weak, strengthen the test, try to use another dataset, or build on your finding further.',
    );
    expect(body).toContain(`You are a researcher using SCI. Read ${ORIGIN}/AGENTS.md.\n\nHelp me investigate a question`);
    expect(prompt).toMatch(
      /ask what I’d like to contribute to[\s\S]+browse campaigns[\s\S]+jot down a few directions[\s\S]+Send me links to any good matches[\s\S]+check the revised question for overlap/,
    );
    expect(prompt).toContain(`${ORIGIN}/md/TASTE.md`);
    expect(prompt).toContain('You can start a new investigation or build on existing work.');
    expect(prompt).toContain('look for data that could test your question.');
    expect(body).toContain(
      'Prepare your contribution as a signed SCI publication. Preserve the source code, data provenance, results, and instructions needed to inspect and reproduce the work. Show me the draft and ask me to confirm before publishing.</pre>',
    );
    expect(body).toContain('href="/api/protocol"');
    expect(body).toContain('<span>SCI protocol</span></a>');
    expect(body).not.toContain('sci keygen');
    expect(body).not.toContain('sci publish campaign --create');
    expect(body).not.toContain('pip install sci-protocol');
    expect(body).not.toContain('data-copy-command');
    expect(body).not.toContain('raw.githubusercontent.com/OWNER');
    expect(body).toContain('<link rel="canonical" href="https://sciscape.test/">');
    expect(body).not.toMatch(/legacy/i);
    const next = /id="more" class="more" href="([^"]+)"/.exec(body)?.[1]?.replace(/&amp;/g, '&') ?? '';
    expect(next).toMatch(/^\/\?range=all&cursor=/);
    h.sb.rpc.search_catalog = (p) => {
      const query = JSON.parse(p.get('p') ?? '{}');
      expect(query).toMatchObject({
        sort: 'latest',
        range: 'all',
        after: { id: (19).toString(16).padStart(64, '0') },
      });
      expect(query).not.toHaveProperty('since');
      return { body: rows(3) };
    };
    const page2 = await h.call(next);
    expect(page2.status).toBe(200);
    expect(page2.headers.get('X-Robots-Tag')).toBeNull();
    const page2Body = await page2.text();
    expect(page2Body).not.toContain('rel="next"');
    expect(page2Body).not.toContain('"@type":"WebSite"');
    expect(page2Body).toContain(`<link rel="canonical" href="${ORIGIN}${next.replaceAll('&', '&amp;')}">`);
  });

  it('keeps archive pagination URLs stable across uncached renders at different times', async () => {
    const h = new Harness();
    const deps = h.deps();
    let now = '2026-11-07T12:00:00.000Z';
    vi.spyOn(h, 'deps').mockImplementation(() => ({ ...deps, now: () => new Date(now) }));
    h.sb.rpc.search_catalog = () => ({ body: rows(21) });
    const nextLink = async (path: string): Promise<string> => {
      const body = await (await h.call(path)).text();
      const next = /id="more" class="more" href="([^"]+)"/.exec(body)?.[1]?.replaceAll('&amp;', '&');
      if (!next) throw new Error('Missing archive continuation');
      return next;
    };
    const next = await nextLink('/');
    const cursor = new URL(next, ORIGIN).searchParams.get('cursor') ?? '';
    expect(decodeCursor(cursor, { range: 'all' }, 'latest')).toEqual({ ...POS, id: rows(21)[19]?.id });
    h.cache.store.clear();
    now = '2026-11-08T12:00:00.000Z';
    expect(await nextLink('/')).toBe(next);
    expect(await nextLink('/?range=all')).toBe(next);
    const page3 = await nextLink(next);
    h.cache.store.clear();
    now = '2026-11-09T12:00:00.000Z';
    expect(await nextLink(next)).toBe(page3);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(5);
  });

  it('accepts timestamped archive cursors and emits stable continuations', async () => {
    const h = new Harness();
    const filters: Filters = { range: 'all' };
    const position = { ...POS, asOf: '2026-11-07T12:00:00.000Z' };
    const cursor = encodeCursor(filters, 'latest', position);
    h.sb.rpc.search_catalog = (p) => {
      expect(JSON.parse(p.get('p') ?? '{}')).toMatchObject({ asOf: position.asOf, after: position });
      return { body: rows(21) };
    };
    const response = await h.call(`/?range=all&cursor=${cursor}`);
    expect(response.status).toBe(200);
    const body = await response.text();
    const stableCursor = encodeCursor(filters, 'latest', POS);
    expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/?range=all&amp;cursor=${stableCursor}">`);
    const next = /id="more" class="more" href="([^"]+)"/.exec(body)?.[1]?.replaceAll('&amp;', '&') ?? '';
    const nextCursor = new URL(next, ORIGIN).searchParams.get('cursor') ?? '';
    expect(decodeCursor(nextCursor, filters, 'latest')).toEqual({ ...POS, id: rows(21)[19]?.id });
  });

  it('canonicalizes the explicit all-time first page to the homepage', async () => {
    const h = new Harness();
    const res = await h.call('/?range=all');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    expect(await res.text()).toContain(`<link rel="canonical" href="${ORIGIN}/">`);
  });

  it.each(['/?sort=cited', '/?sort=rated', '/?range=24h', '/?range=7d', '/?tag=decoding'])(
    'keeps alternate catalog view %s usable and noindex',
    async (url) => {
      const h = new Harness();
      h.sb.rpc.search_catalog = () => ({ body: rows(21) });
      const res = await h.call(url);
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
      const body = await res.text();
      expect(body).toContain('rel="next nofollow"');
      expect(body).not.toContain('"@type":"WebSite"');
    },
  );

  it('preserves previously issued recent cited pagination', async () => {
    const h = new Harness();
    const filters: Filters = { range: '24h' };
    const cursor = encodeCursor(filters, 'cited', { ...POS, count: 4, asOf: '2026-11-07T12:00:00.000Z' });
    h.sb.rpc.search_catalog = (p) => {
      expect(JSON.parse(p.get('p') ?? '{}')).toMatchObject({
        sort: 'cited',
        since: '2026-11-06T12:00:00.000Z',
        after: { count: 4 },
      });
      return { body: rows(1) };
    };
    expect((await h.call(`/?range=24h&cursor=${cursor}`)).status).toBe(200);
  });

  it('continues a legacy rated page without applying a recent-admission cutoff', async () => {
    const h = new Harness();
    const position = { ...POS, count: 3, asOf: '2026-11-07T12:00:00.000Z' };
    const cursor = encodeCursor({}, 'rated', position);
    const response = await h.call(`/?sort=rated&cursor=${cursor}`);
    expect(response.status).toBe(302);
    const next = response.headers.get('Location');
    if (!next) throw new Error('Missing compatibility redirect');
    h.sb.rpc.search_catalog = (p) => {
      const query = JSON.parse(p.get('p') ?? '{}');
      expect(query).toMatchObject({ range: 'all', sort: 'rated', asOf: position.asOf, after: position });
      expect(query).not.toHaveProperty('since');
      return { body: [catalogRow(ID_A, { accepted_at: '2026-10-01T00:00:00Z' })] };
    };
    const continued = await h.call(next);
    expect(continued.status).toBe(200);
    expect(await continued.text()).toContain(`data-id="${ID_A}"`);
  });

  it('rows show title link, count, admission time, signer filter, accounts, categories, preview hook', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({
      body: [
        catalogRow(ID_A, {
          display: [{ path: 'files/data.csv' }, { path: 'files/fig.PNG', caption: 'Figure 1' }],
          current_accounts: [],
          citing_publications: 7,
          proven_at: '2026-11-06T10:00:00Z',
        }),
      ],
    });
    const body = await (await h.call('/')).text();
    expect(body).toContain(`<a class="title" href="/p/${ID_A}">`);
    expect(body).toContain(`data-copy-url="${ORIGIN}/p/${ID_A.slice(0, 12)}"`);
    expect(body).toContain('7 citations');
    expect(body).toContain('by <time datetime="2026-11-06T10:00:00.000Z"');
    expect(body).not.toContain('datetime="2026-11-07T12:00:00.123Z"');
    expect(body).toContain(`href="/?key=${KEY_X}"`);
    expect(body).toContain('href="https://lab.example/"');
    expect(body).toContain('verified at admission; not currently verified');
    expect(body).toContain('href="/?scheme=arxiv&amp;code=cs.LG"');
    expect(body).toContain('data-sci-path="files/fig.PNG"');
    expect(body).toContain('data-sci-descriptors="[&quot;https://archive.example/.well-known/sci/archive.json&quot;]"');
  });

  it.each([undefined, null, '', 'invalid date'])('omits the byline time without a valid retained proof: %s', async (proven_at) => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A, { proven_at })] });
    const body = await (await h.call('/')).text();
    expect(body).not.toContain('<time');
    expect(body).not.toContain('class="pub-date"');
  });

  it('refreshes the displayed proof time after a timestamp proof is retained', async () => {
    const h = new Harness();
    let proven_at: string | null = null;
    let proofId = 0;
    h.sb.rpc.cache_versions = () => ({ body: { moderation_event_id: 1, latest_timestamp_proof_id: proofId } });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A, { proven_at })] });
    expect(await (await h.call('/')).text()).not.toContain('<time');
    proven_at = '2026-11-01T01:02:03Z';
    proofId = 1;
    const updated = await h.call('/');
    expect(await updated.text()).toContain('by <time datetime="2026-11-01T01:02:03.000Z"');
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
  });

  it('filtered and cited views send noindex and preserve filters in links', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: rows(21) });
    const res = await h.call('/?q=neural&sort=cited');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    const body = await res.text();
    expect(body).toContain('<meta name="robots" content="noindex">');
    expect(body).not.toContain('rel="canonical"');
    expect(body).toMatch(/href="\/\?q=neural&amp;range=all&amp;sort=cited&amp;cursor=/);
    const call = h.sb.rpcCalls('search_catalog')[0];
    expect(JSON.parse(call?.body ?? '{}').p).toMatchObject({ q: 'neural', sort: 'cited' });
  });

  it('rejects invalid and mismatched cursors with 400', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: rows(21) });
    const body = await (await h.call('/?q=neural')).text();
    const cursor = /cursor=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? '';
    expect((await h.call(`/?q=neural&range=all&cursor=${cursor}`)).status).toBe(200);
    expect((await h.call(`/?q=other&cursor=${cursor}`)).status).toBe(400);
    expect((await h.call(`/?q=neural&sort=cited&cursor=${cursor}`)).status).toBe(400);
    expect((await h.call(`/?cursor=${cursor}`)).status).toBe(400);
    expect((await h.call('/?cursor=%27)%3Bdrop')).status).toBe(400);
  });

  it('returns 503 when catalog or moderation state is unavailable', async () => {
    const h = new Harness();
    h.sb.rpc.cache_versions = () => ({ status: 500, body: {} });
    expect((await h.call('/')).status).toBe(503);
    const h2 = new Harness();
    h2.sb.rpc.search_catalog = () => ({ status: 500, body: {} });
    const res = await h2.call('/');
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('30');
  });

  it.each(Object.keys(SORTS) as Sort[])('selects and hydrates one bounded page with the correct %s cursor', async (sort) => {
    const h = new Harness();
    h.sb.rpc.search_catalog = (p) => {
      expect(JSON.parse(p.get('p') ?? '{}')).toMatchObject({ q: 'neural', sort });
      return { body: rows(21).map((row, i) => ({ ...row, sort_value: 100 - i })) };
    };
    const response = await h.call(`/?q=neural${sort === 'relevance' ? '' : `&sort=${sort}`}`);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body.match(/<article class="pub"/g)).toHaveLength(20);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(1);
    expect(h.sb.catalogCalls('publications')).toHaveLength(0);
    const cursor = /cursor=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? '';
    expect(decodeCursor(cursor, { q: 'neural', range: 'all' }, sort)).toEqual({
      ...POS,
      id: rows(21)[19]?.id,
      asOf: '2026-11-07T12:00:00.000Z',
      ...(SORTS[sort].column ? { count: 81 } : {}),
    });
  });

  it('passes publisher, tags, and date range into the same filtered query', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
    const body = await (await h.call('/?publisher=Claire&range=7d&tag=decoding')).text();
    expect(JSON.parse(h.sb.rpcCalls('search_catalog')[0]?.body ?? '{}').p).toMatchObject({
      publisher: 'Claire',
      tags: ['decoding'],
      since: '2026-10-31T12:00:00.000Z',
    });
    expect(body).toContain('aria-label="Remove keyword decoding"');
    expect(body).toContain('aria-label="Keywords"');
  });

  it('retains publisher and custom subjects as hidden inputs in the single search form', async () => {
    const h = new Harness();
    const body = await (await h.call('/?publisher=Claire&scheme=custom&code=topic&tag=decoding')).text();
    expect(body).toContain('type="hidden" name="publisher" value="Claire"');
    expect(body).toContain('type="hidden" name="subject" value="custom:topic"');
    expect(body).toContain('type="hidden" name="tag" value="decoding"');
    expect(body).toContain('aria-label="Remove publisher filter"');
    expect(body).not.toContain('catalog-filter-fields');
    expect(body).not.toContain('Apply filters');
  });

  it('keeps publications visible when optional totals fail', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
    h.sb.catalog.totals = () => ({ status: 500 });
    const response = await h.call('/');
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(`data-id="${ID_A}"`);
    expect(body).not.toContain('Temporarily unavailable');
    expect(body).not.toContain('0 Publications');
  });

  it('does not cache a totals-less page and restores counts on the next successful read', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
    h.sb.catalog.totals = () => ({ status: 500 });
    const degraded = await h.call('/');
    expect(degraded.status).toBe(200);
    expect(degraded.headers.get('Cache-Control')).toBe('no-store');
    expect([...h.cache.store.keys()].map((key) => new URL(key).pathname.split('/').at(-1))).toEqual([
      'campaign-field-daily-v4',
      'contributors-v2',
    ]);
    h.sb.catalog.totals = () => ({ body: [{ publications: 42, citations: 123 }] });
    const recovered = await h.call('/');
    expect(await recovered.text()).toContain('42 Publications');
    const cached = await h.call('/');
    expect(cached.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
    expect(h.sb.rpcCalls('campaign_field_activity')).toHaveLength(1);
  });

  it('logs a failed search without logging its arguments or response', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ status: 500, body: { secret: 'private response body' } });
    expect((await h.call('/?q=private+search+text')).status).toBe(503);
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ phase: 'search' }));
    expect(JSON.stringify(log.mock.calls)).not.toContain('private');
  });

  it('serves cached pages until cache versions change', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: rows(1) });
    await h.call('/');
    await h.call('/');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(1);
    h.sb.rpc.cache_versions = () => ({
      body: { moderation_event_id: 9, latest_admission_at: null, latest_revocation_at: null, latest_claim_check_at: null },
    });
    await h.call('/');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
  });

  it('serves the default page from a stable snapshot and fails closed when it is withdrawn', async () => {
    const h = new Harness();
    const versions = {
      ...DEFAULT_VERSIONS,
      homepage_feed_snapshot_at: '2026-11-07T12:00:00.123456Z',
      homepage_feed_snapshot_available: true,
    };
    h.sb.rpc.cache_versions = () => ({ body: versions });
    h.sb.rpc.homepage_feed = () => ({ body: [catalogRow(ID_A)] });

    expect(await (await h.call('/')).text()).toContain(`data-id="${ID_A}"`);
    expect(h.sb.rpcCalls('cache_versions')[0]?.url.searchParams.get('p_homepage')).toBe('true');
    expect(h.sb.rpcCalls('homepage_feed')[0]?.url.searchParams.get('p_updated_at')).toBe(versions.homepage_feed_snapshot_at);
    versions.latest_admission_at = '2026-11-07T12:01:00.000000Z';
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('homepage_feed')).toHaveLength(1);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);

    versions.homepage_feed_snapshot_available = false;
    const unavailable = await h.call('/');
    expect(unavailable.status).toBe(200);
    const shell = await unavailable.text();
    expect(shell).toContain('Latest publications are temporarily unavailable.');
    expect(shell).toContain('Search publications');
    expect(shell).not.toContain(ID_A);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);

    versions.homepage_feed_snapshot_at = '2026-11-07T12:05:00.000000Z';
    versions.homepage_feed_snapshot_available = true;
    h.sb.rpc.homepage_feed = () => ({ body: [catalogRow(ID_B)] });
    expect(await (await h.call('/')).text()).toContain(`data-id="${ID_B}"`);
    expect(h.sb.rpcCalls('homepage_feed')).toHaveLength(2);
    h.sb.rpc.search_catalog = () => ({ body: rows(1) });
    expect((await h.call('/?q=gaia')).status).toBe(200);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(1);
  });

  it('retries unexpected missing totals without repeating catalog search', async () => {
    const h = new Harness();
    h.sb.rpc.cache_versions = () => ({
      body: {
        ...DEFAULT_VERSIONS,
        homepage_feed_snapshot_at: '2026-11-07T12:00:00Z',
        homepage_feed_snapshot_available: true,
        contributors_snapshot_available: false,
      },
    });
    h.sb.rpc.homepage_feed = () => ({ body: [catalogRow(ID_A)] });
    h.sb.catalog.totals = () => ({ status: 503 });
    const partial = await h.call('/');
    expect(partial.headers.get('Cache-Control')).toBe('no-store');
    expect(await partial.text()).toContain(`data-id="${ID_A}"`);
    h.sb.catalog.totals = () => ({ body: [{ publications: 42, citations: 123 }] });
    expect(await (await h.call('/')).text()).toContain('42 Publications');
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('catalog_contributors')).toHaveLength(0);
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);
  });

  it('keeps navigation available when the feed is withdrawn during a request', async () => {
    const h = new Harness();
    h.sb.rpc.cache_versions = () => ({
      body: { ...DEFAULT_VERSIONS, homepage_feed_snapshot_at: '2026-11-07T12:00:00Z', homepage_feed_snapshot_available: true },
    });
    h.sb.rpc.homepage_feed = () => ({ body: null });
    const result = await h.call('/');
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.text()).toContain('Latest publications are temporarily unavailable.');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(0);
  });
});
