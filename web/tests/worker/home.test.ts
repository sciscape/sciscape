import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeCursor, encodeCursor, type Filters, parseHomeQuery, SORTS, type Sort } from '../../src/cursor.ts';
import { catalogRow, Harness, ID_A, KEY_X, ORIGIN } from '../helpers.ts';

const POS = { accepted_at: '2026-11-07T12:00:00.123456+00:00', id: ID_A };

function rows(n: number): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => catalogRow(i.toString(16).padStart(64, '0')));
}

describe('cursor encoding', () => {
  it('round-trips and binds filters and sort', () => {
    const f: Filters = { q: 'neural decoding', domain: 'lab.example' };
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

  it('defaults to the recent cited feed and ranks text searches by relevance', () => {
    const parse = (input: string) => parseHomeQuery(new URLSearchParams(input));
    expect(parse('')).toMatchObject({ kind: 'ok', query: { sort: 'cited' } });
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
    expect(parse('sort=cited')).toEqual({ kind: 'redirect', location: '/' });
    expect(parse('q=&subject=arxiv%3Acs.LG&sort=cited')).toEqual({ kind: 'redirect', location: '/?scheme=arxiv&code=cs.LG&sort=cited' });
    expect(parse('domain=Lab.Example')).toEqual({ kind: 'redirect', location: '/?domain=lab.example' });
    expect(parse('utm_source=x')).toEqual({ kind: 'redirect', location: '/' });
  });
});

describe('GET /', () => {
  afterEach(() => vi.restoreAllMocks());
  it('renders rows, totals, sidebar, and a crawlable next link; unfiltered latest is indexable', async () => {
    const h = new Harness();
    h.sb.rpc.search_catalog = () => ({ body: rows(21) });
    const res = await h.call('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    const body = await res.text();
    expect(body).toContain('3 Publications');
    expect(body).toContain('5 Citations');
    expect(body.match(/<article class="pub"/g)).toHaveLength(20);
    expect(body).toContain('rel="next"');
    expect(body).toContain('<h2>How to read and publish here</h2>');
    expect(body).toContain('<meta property="og:title" content="sciscape · SCI publications">');
    expect(body).toContain('<meta property="og:type" content="website">');
    expect(body).toContain('Point your agent to this file to get started.');
    expect(body).toContain('href="/AGENTS.md"');
    expect(body).not.toContain('href="/agents"');
    expect(body).toContain('href="/api/protocol"');
    expect(body).toContain('<span>SCI protocol specification</span>');
    expect(body).not.toContain('sci keygen');
    expect(body).not.toContain('sci publish campaign --create');
    expect(body).not.toContain('pip install sci-protocol');
    expect(body).not.toContain('data-copy-command');
    expect(body).not.toContain('raw.githubusercontent.com/OWNER');
    expect(body).toContain('<link rel="canonical" href="https://sciscape.test/">');
    expect(body).not.toMatch(/legacy/i);
    const next = /id="more" class="more" href="([^"]+)"/.exec(body)?.[1]?.replace(/&amp;/g, '&') ?? '';
    expect(next).toMatch(/^\/\?range=24h&cursor=/);
    h.sb.rpc.search_catalog = (p) => {
      expect(JSON.parse(p.get('p') ?? '{}')).toMatchObject({
        since: '2026-11-06T12:00:00.000Z',
        after: { id: (19).toString(16).padStart(64, '0') },
      });
      return { body: rows(3) };
    };
    const page2 = await h.call(next);
    expect(page2.status).toBe(200);
    expect(page2.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await page2.text()).not.toContain('rel="next"');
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
    expect(body).toContain('href="/?domain=lab.example"');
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

  it('passes a semantic vector and keeps the lexical fallback available', async () => {
    const h = new Harness();
    const base = h.deps();
    const vector = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
    h.deps = () => ({ ...base, embed: async () => ({ data: [vector] }) });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
    expect((await h.call('/?q=brain+activity')).status).toBe(200);
    expect(JSON.parse(h.sb.rpcCalls('search_catalog')[0]?.body ?? '{}').p.embedding).toEqual(vector);
    h.deps = () => ({
      ...base,
      embed: async () => {
        throw new Error('model unavailable');
      },
    });
    const response = await h.call('/?q=neural+signals');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(JSON.parse(h.sb.rpcCalls('search_catalog')[1]?.body ?? '{}').p.embedding).toBeUndefined();
  });

  it('keeps a keyword cursor in keyword mode after semantic search is enabled', async () => {
    const h = new Harness();
    const base = h.deps();
    const embed = vi.fn(async () => ({ data: [[1]] }));
    h.deps = () => ({ ...base, embed });
    h.sb.rpc.search_catalog = () => ({ body: [catalogRow(ID_A)] });
    const keyword = encodeCursor({ q: 'neural' }, 'relevance', POS);
    const hybrid = encodeCursor({ q: 'neural' }, 'relevance', { ...POS, hybrid: true });
    const keywordRedirect = await h.call(`/?q=neural&cursor=${keyword}`);
    expect(keywordRedirect.status).toBe(302);
    const keywordNext = keywordRedirect.headers.get('Location');
    if (!keywordNext) throw new Error('Missing keyword cursor redirect');
    expect((await h.call(keywordNext)).status).toBe(200);
    expect(embed).not.toHaveBeenCalled();
    const hybridRedirect = await h.call(`/?q=neural&cursor=${hybrid}`);
    expect(hybridRedirect.status).toBe(302);
    const hybridNext = hybridRedirect.headers.get('Location');
    if (!hybridNext) throw new Error('Missing hybrid cursor redirect');
    expect((await h.call(hybridNext)).status).toBe(503);
    expect(embed).toHaveBeenCalledTimes(1);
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
    expect(h.cache.store.size).toBe(0);
    h.sb.catalog.totals = () => ({ body: [{ publications: 42, citations: 123 }] });
    const recovered = await h.call('/');
    expect(await recovered.text()).toContain('42 Publications');
    const cached = await h.call('/');
    expect(cached.headers.get('X-Sciscape-Cache')).toBe('hit');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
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
});
