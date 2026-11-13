import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogParams, decodeCursor, encodeCursor, type Filters, parseHomeQuery, SORTS, type Sort } from '../../src/cursor.ts';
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
    const cited = encodeCursor(f, 'cited7d', { ...POS, count: 4 });
    expect(decodeCursor(cited, f, 'cited7d')).toEqual({ ...POS, count: 4 });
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

  it('builds keyset continuation filters', () => {
    const p = new URLSearchParams(catalogParams({ filters: {}, sort: 'latest', after: POS, cursor: 'x' }));
    expect(p.get('or')).toBe(`(accepted_at.lt.${POS.accepted_at},and(accepted_at.eq.${POS.accepted_at},id.lt.${ID_A}))`);
    expect(p.get('order')).toBe('accepted_at.desc,id.desc');
    expect(p.get('limit')).toBe('21');
    const c = new URLSearchParams(catalogParams({ filters: {}, sort: 'cited24h', after: { ...POS, count: 5 }, cursor: 'x' }));
    expect(c.get('order')).toBe('citing_publications_24h.desc,accepted_at.desc,id.desc');
    expect(c.get('or')).toContain('(citing_publications_24h.lt.5,and(citing_publications_24h.eq.5,or(accepted_at.lt.');
    expect(c.get('select')).toContain('citing_publications_24h');
  });

  it('maps filters to PostgREST operators', () => {
    const p = new URLSearchParams(
      catalogParams({
        filters: { q: 'neural decoding', prefix: 'ab', scheme: 'arxiv', code: 'cs.LG', domain: 'lab.example', key: KEY_X },
        sort: 'latest',
        after: null,
        cursor: null,
      }),
    );
    expect(p.get('search_text')).toBe('plfts(simple).neural decoding');
    expect(p.get('id')).toBe('like.ab*');
    expect(p.get('categories')).toBe('cs.[{"scheme":"arxiv","code":"cs.LG"}]');
    expect(p.get('admission_accounts')).toBe('cs.[{"type":"domain","id":"lab.example"}]');
    expect(p.get('public_key->>x')).toBe(`eq.${KEY_X}`);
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
    expect(parse('sort=latest')).toEqual({ kind: 'redirect', location: '/' });
    expect(parse('q=&subject=arxiv%3Acs.LG&sort=cited')).toEqual({ kind: 'redirect', location: '/?scheme=arxiv&code=cs.LG&sort=cited' });
    expect(parse('domain=Lab.Example')).toEqual({ kind: 'redirect', location: '/?domain=lab.example' });
    expect(parse('utm_source=x')).toEqual({ kind: 'redirect', location: '/' });
  });
});

describe('GET /', () => {
  afterEach(() => vi.restoreAllMocks());
  it('renders rows, totals, sidebar, and a crawlable next link; unfiltered latest is indexable', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: rows(21) });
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
    expect(next).toMatch(/^\/\?cursor=/);
    h.sb.catalog.publications = (p) => {
      if (!p.get('id')?.startsWith('in.')) expect(p.get('or')).toContain(`id.lt.${(19).toString(16).padStart(64, '0')}`);
      return { body: rows(3) };
    };
    const page2 = await h.call(next);
    expect(page2.status).toBe(200);
    expect(page2.headers.get('X-Robots-Tag')).toBeNull();
    expect(await page2.text()).not.toContain('rel="next"');
  });

  it('rows show title link, count, admission time, signer filter, accounts, categories, preview hook', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({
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
    h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { proven_at })] });
    const body = await (await h.call('/')).text();
    expect(body).not.toContain('<time');
    expect(body).not.toContain('class="pub-date"');
  });

  it('refreshes the displayed proof time after a timestamp proof is retained', async () => {
    const h = new Harness();
    let proven_at: string | null = null;
    let proofId = 0;
    h.sb.rpc.cache_versions = () => ({ body: { moderation_event_id: 1, latest_timestamp_proof_id: proofId } });
    h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { proven_at })] });
    expect(await (await h.call('/')).text()).not.toContain('<time');
    proven_at = '2026-11-01T01:02:03Z';
    proofId = 1;
    const updated = await h.call('/');
    expect(await updated.text()).toContain('by <time datetime="2026-11-01T01:02:03.000Z"');
    expect((await h.call('/')).headers.get('X-Sciscape-Cache')).toBe('hit');
  });

  it('filtered and cited views send noindex and preserve filters in links', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: rows(21) });
    const res = await h.call('/?q=neural&sort=cited');
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    const body = await res.text();
    expect(body).toContain('<meta name="robots" content="noindex">');
    expect(body).not.toContain('rel="canonical"');
    expect(body).toMatch(/href="\/\?q=neural&amp;sort=cited&amp;cursor=/);
    const call = h.sb.catalogCalls('publications')[0];
    expect(call?.url.searchParams.get('search_text')).toBe('plfts(simple).neural');
  });

  it('rejects invalid and mismatched cursors with 400', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: rows(21) });
    const body = await (await h.call('/?q=neural')).text();
    const cursor = /cursor=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? '';
    expect((await h.call(`/?q=neural&cursor=${cursor}`)).status).toBe(200);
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
    h2.sb.catalog.publications = () => ({ status: 500, body: {} });
    const res = await h2.call('/');
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('30');
  });

  it.each(Object.keys(SORTS) as Sort[])('bounds display lookups and preserves page order/cursors for %s', async (sort) => {
    const h = new Harness();
    const column = SORTS[sort].column;
    const selected = rows(21).map((row, i) => ({
      id: row.id,
      accepted_at: row.accepted_at,
      ...(column ? { [column]: 100 - i } : {}),
    }));
    h.sb.catalog.publications = (p) => {
      if (!p.get('id')?.startsWith('in.')) {
        expect(p.get('select')).toBe(`id,accepted_at${column ? `,${column}` : ''}`);
        expect(p.get('search_text')).toBe('plfts(simple).neural');
        expect(p.get('limit')).toBe('21');
        return { body: selected };
      }
      expect(p.get('id')).toBe(`in.(${selected.map((row) => row.id).join(',')})`);
      expect(p.get('limit')).toBe('21');
      expect(p.get('select')).toContain('abstract');
      // Details may arrive in a different order, with updated citation counts.
      return {
        body: rows(21)
          .reverse()
          .map((row) => ({ ...row, ...(column ? { [column]: 999 } : {}) })),
      };
    };
    const response = await h.call(`/?q=neural${sort === 'latest' ? '' : `&sort=${sort}`}`);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body.match(/<article class="pub"/g)).toHaveLength(20);
    expect(body.indexOf(`data-id="${selected[0]?.id}"`)).toBeLessThan(body.indexOf(`data-id="${selected[1]?.id}"`));
    const cursor = /cursor=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? '';
    expect(decodeCursor(cursor, { q: 'neural' }, sort)).toEqual({
      accepted_at: POS.accepted_at,
      id: selected[19]?.id,
      ...(column ? { count: 81 } : {}),
    });
  });

  it('omits rows removed from the public view between page selection and detail lookup', async () => {
    const h = new Harness();
    const selected = rows(2);
    h.sb.catalog.publications = (p) => ({ body: p.get('id')?.startsWith('in.') ? selected.slice(1) : selected });
    const body = await (await h.call('/')).text();
    expect(body).not.toContain(`data-id="${selected[0]?.id}"`);
    expect(body).toContain(`data-id="${selected[1]?.id}"`);
  });

  it.each(Object.keys(SORTS) as Sort[])('keeps continuation after moderation removes rows for %s', async (sort) => {
    const column = SORTS[sort].column;
    for (const removed of ['first', 'sentinel', 'all']) {
      const h = new Harness();
      const selected = rows(21).map((row, i) => ({ ...row, ...(column ? { [column]: 100 - i } : {}) }));
      const remaining = removed === 'all' ? [] : removed === 'first' ? selected.slice(1) : selected.slice(0, 20);
      h.sb.catalog.publications = (p) => ({ body: p.get('id')?.startsWith('in.') ? remaining : selected });
      const response = await h.call(sort === 'latest' ? '/' : `/?sort=${sort}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body.match(/<article class="pub"/g) ?? []).toHaveLength(remaining.length);
      expect(body).toContain('id="more"');
      const cursor = /cursor=([A-Za-z0-9_-]+)/.exec(body)?.[1] ?? '';
      const position = removed === 'sentinel' ? 19 : 20;
      expect(decodeCursor(cursor, {}, sort)).toEqual({
        accepted_at: POS.accepted_at,
        id: selected[position]?.id,
        ...(column ? { count: 100 - position } : {}),
      });
      if (removed === 'all') expect(body).toContain('Continue to the next page.');
      h.sb.catalog.publications = () => ({ body: [] });
      const next = `/?${sort === 'latest' ? '' : `sort=${sort}&`}cursor=${cursor}`;
      expect(await (await h.call(next)).text()).not.toContain('id="more"');
    }
  });

  it('preserves prefix filtering on the candidate read', async () => {
    const h = new Harness();
    h.sb.catalog.publications = (p) => {
      if (p.get('id')?.startsWith('in.')) {
        expect(p.get('id')).toBe(`in.(${ID_A})`);
        return { body: [catalogRow(ID_A)] };
      }
      expect(p.get('id')).toBe('like.aaaa*');
      expect(p.get('select')).toBe('id,accepted_at');
      expect(p.get('order')).toBe('accepted_at.desc,id.desc');
      return { body: [catalogRow(ID_A)] };
    };
    const response = await h.call('/?prefix=aaaa');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`data-id="${ID_A}"`);
    expect(h.sb.catalogCalls('publications')).toHaveLength(2);
  });

  it('does not load details for an empty page or interpolate malformed IDs', async () => {
    const h = new Harness();
    expect((await h.call('/')).status).toBe(200);
    expect(h.sb.catalogCalls('publications')).toHaveLength(1);
    const bad = new Harness();
    bad.sb.catalog.publications = () => ({ body: [{ id: 'bad),id.neq.x', accepted_at: POS.accepted_at }] });
    expect((await bad.call('/')).status).toBe(503);
    expect(bad.sb.catalogCalls('publications')).toHaveLength(1);
  });

  it('keeps publications visible when optional totals fail', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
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
    h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A)] });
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
    expect(h.sb.catalogCalls('publications')).toHaveLength(4);
  });

  it.each(['candidates', 'details', 'non-array', 'invalid-ids'])('logs a safe phase for %s failure', async (failure) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = new Harness();
    h.sb.catalog.publications = (p) => {
      if (failure === 'non-array') return { body: { secret: 'private response body' } };
      if (failure === 'invalid-ids') return { body: [{ id: 'private malformed ID' }] };
      if (failure === 'candidates' || p.get('id')?.startsWith('in.')) return { status: 500, body: { secret: 'private response body' } };
      return { body: [catalogRow(ID_A)] };
    };
    expect((await h.call('/?q=private+search+text')).status).toBe(503);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ phase: failure === 'details' ? 'details' : 'candidates' }),
    );
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain('private');
    expect(logged).not.toContain(h.env.SUPABASE_ANON_KEY);
    expect(logged).not.toContain(h.env.SCISCAPE_GATEWAY_SECRET);
  });

  it('returns an error instead of an empty catalog when the detail lookup fails', async () => {
    const h = new Harness();
    h.sb.catalog.publications = (p) => (p.get('id')?.startsWith('in.') ? { status: 500 } : { body: [catalogRow(ID_A)] });
    expect((await h.call('/')).status).toBe(503);
  });

  it('serves cached pages until cache versions change', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: rows(1) });
    await h.call('/');
    await h.call('/');
    expect(h.sb.catalogCalls('publications')).toHaveLength(2);
    h.sb.rpc.cache_versions = () => ({
      body: { moderation_event_id: 9, latest_admission_at: null, latest_revocation_at: null, latest_claim_check_at: null },
    });
    await h.call('/');
    expect(h.sb.catalogCalls('publications')).toHaveLength(4);
  });
});
