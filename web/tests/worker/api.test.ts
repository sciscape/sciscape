import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANON, Harness, ID_A, KEY_X, ORIGIN, SECRET } from '../helpers.ts';

function expectCors(res: Response): void {
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(res.headers.get('Access-Control-Expose-Headers')).toContain('Content-Range');
  expect(res.headers.get('Access-Control-Expose-Headers')).toContain('Retry-After');
  expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
}

async function errorBody(res: Response): Promise<{ code: string; message: string; retryable: boolean }> {
  const body = (await res.json()) as { error: { code: string; message: string; retryable: boolean } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(typeof body.error.retryable).toBe('boolean');
  return body.error;
}

describe('service discovery', () => {
  it('reports the running release without caching or exposing bindings', async () => {
    const h = new Harness();
    h.env.SCISCAPE_COMMIT = 'a'.repeat(40);
    const res = await h.call('/api/version');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ commit: 'a'.repeat(40) });
    expect((await h.call('/api/version', { method: 'POST' })).status).toBe(405);
    expect(await (await h.call('/api/version', { method: 'HEAD' })).text()).toBe('');
  });

  it('serves the index descriptor from PUBLIC_ORIGIN', async () => {
    const h = new Harness();
    const res = await h.call('/.well-known/sci/index.json');
    expect(res.status).toBe(200);
    expectCors(res);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const d = (await res.json()) as Record<string, string>;
    expect(d.schema).toBe('sci-index/0.1');
    expect(d.publication_lookup_url).toBe(`${ORIGIN}/api/publications/{id}/sources`);
    expect(d.revocation_lookup_url).toBe(`${ORIGIN}/api/keys/{x}/revocation/{file}`);
    expect(d.reader_url).toBe(`${ORIGIN}/reader?sha={id}`);
    expect(d.catalog_schema).toBe('sciscape_catalog_v1');
    expect(d.protocol_url).toBe(`${ORIGIN}/api/protocol`);
    expect(d.rating_url).toBe(`${ORIGIN}/api/submit/rating`);
    expect(d.vote_url).toBe(`${ORIGIN}/api/submit/vote`);
    expect(d.search_url).toBe(`${ORIGIN}/api/search`);
    expect(d.campaign_search_url).toBe(d.search_url);
    expect(d.campaigns_url).toBe(`${ORIGIN}/api/campaigns`);
    expect(Object.keys(d)).toHaveLength(21);
  });

  it.each([
    { suffix: '', expected: {} },
    { suffix: '&subject=arxiv%3Aq-bio.NC', expected: { scheme: 'arxiv', code: 'q-bio.NC' } },
    { suffix: '&sort=latest&contributions_only=true', expected: { sort: 'latest', contributions_only: true } },
  ])('paginates scoped API search at the requested page size ($suffix)', async ({ suffix, expected }) => {
    const h = new Harness();
    const firstId = 'a'.repeat(64);
    const secondId = 'b'.repeat(64);
    const boundary = '2026-11-08T12:00:00Z';
    h.sb.rpc.campaign_scope = () => ({ body: { canonical_id: null, label: 'Neuroscience' } });
    h.sb.rpc.search_catalog = (params) => {
      const query = JSON.parse(params.get('p') ?? '{}');
      expect(query).toMatchObject({ campaign: 'neuroscience', ...expected });
      const remaining = { id: secondId, accepted_at: '2026-11-07T12:00:00Z' };
      if (!query.after) return { body: [{ id: firstId, accepted_at: boundary }, remaining] };
      expect(query.after).toMatchObject({ id: firstId, accepted_at: boundary });
      return { body: [remaining] };
    };
    const url = `/api/search?campaign=neuroscience&limit=1${suffix}`;
    const first = await h.call(url);
    expect(first.status).toBe(200);
    const page = (await first.json()) as { results: { id: string }[]; next_cursor: string };
    expect(page.results.map(({ id }) => id)).toEqual([firstId]);
    expect(page.next_cursor).toBeTruthy();
    const next = await h.call(`${url}&cursor=${page.next_cursor}`);
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ results: [{ id: secondId }], next_cursor: null });
    expect((await h.call('/api/search?campaign=neuroscience&limit=21')).status).toBe(400);
    expect((await h.call(`${url}&limit=2`)).status).toBe(400);
    expect((await errorBody(await h.call(`${url}&cursor=invalid`))).code).toBe('invalid_query');
    expect((await errorBody(await h.call(`${url}&cursor=`))).code).toBe('invalid_query');
    expect((await errorBody(await h.call(`${url}&range=7d&cursor=${page.next_cursor}`))).code).toBe('invalid_query');
    expect(h.sb.rpcCalls('search_catalog')).toHaveLength(2);
  });

  it('renders the vendored SCI protocol with its GitHub source before the Markdown, without backend configuration', async () => {
    const source = JSON.parse(readFileSync(new URL('../../src/vendor/sci/SOURCE.json', import.meta.url), 'utf8'));
    const target = `${source.repository}/blob/${source.commit}/protocol/README.md`;
    const h = new Harness();
    h.env = { PUBLIC_ORIGIN: ORIGIN };
    for (const method of ['GET', 'HEAD']) {
      const res = await h.call('/api/protocol', { method });
      expect(res.status).toBe(200);
      expect(res.headers.has('Location')).toBe(false);
      expect(res.headers.get('Content-Type')).toContain('text/html');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
      expectCors(res);
      const body = await res.text();
      if (method === 'HEAD') {
        expect(body).toBe('');
      } else {
        expect(body).toContain(`<a href="${target}"><svg`);
        expect(body).toContain('View protocol specification on GitHub');
        expect(body).toContain('<h1 id="sci">SCI</h1>');
        expect(body.indexOf('View protocol specification on GitHub')).toBeLessThan(body.indexOf('<h1 id="sci">'));
        expect(body).toContain('<h3 id="21-baseline-publications">');
        expect(body).toContain('<table>');
        expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/api/protocol">`);
        expect(body).not.toContain('<script');
      }
    }
    const rejected = await h.call('/api/protocol', { method: 'POST' });
    expect(rejected.status).toBe(405);
    expect(rejected.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
    expect(rejected.headers.has('Location')).toBe(false);
    expectCors(rejected);
    expect(h.sb.requests).toHaveLength(0);
  });

  it('serves readable HTML policy and docs with CORS', async () => {
    const h = new Harness();
    const policy = await h.call('/api/policy');
    expectCors(policy);
    expect(policy.status).toBe(200);
    expect(policy.headers.get('Content-Type')).toContain('text/html');
    expect(policy.headers.get('Content-Security-Policy')).toContain("style-src 'self'");
    const p = await policy.text();
    expect(p).toContain('<h1>Admission policy</h1>');
    expect(p).toContain('baseline publications');
    expect(p).toContain('href="/api/protocol#21-baseline-publications"');
    expect(p).toContain('At most 4 proofs');
    expect(p).toContain('rel="stylesheet" href="/assets/style.css?v=');
    expect(p).not.toContain('<script');
    const head = await h.call('/api/policy', { method: 'HEAD' });
    expect(head.headers.get('Content-Type')).toContain('text/html');
    expect(await head.text()).toBe('');
    const docs = await h.call('/api/docs');
    expect(docs.status).toBe(200);
    expect(docs.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const text = await docs.text();
    expect(text).toContain('/api/submit/publication');
    expect(text).toContain('href="/api/protocol"');
    expect(text).toContain('<code>/api/protocol</code>');
    expect(text).toContain('cli/README.md');
    expect((await h.call('/api/policy', { method: 'POST' })).status).toBe(405);
  });

  it('unknown API routes return JSON 404 with CORS', async () => {
    const h = new Harness();
    const res = await h.call('/api/nope');
    expect(res.status).toBe(404);
    expectCors(res);
    expect((await errorBody(res)).code).toBe('not_found');
  });

  it('reports 503 (not internals) when configuration is missing', async () => {
    const h = new Harness();
    h.env = { ...h.env, SUPABASE_ANON_KEY: '' };
    const res = await h.call(`/api/publications/${ID_A}/sources`);
    expect(res.status).toBe(503);
    expectCors(res);
    const e = await errorBody(res);
    expect(e.message).not.toContain('SUPABASE');
  });
});

describe('CORS preflight and security headers', () => {
  const routes = [
    '/.well-known/sci/index.json',
    '/api/policy',
    '/api/docs',
    '/api/protocol',
    `/api/publications/${ID_A}/sources`,
    `/api/publications/${ID_A}/timestamps`,
    `/api/keys/${KEY_X}/revocation/revocation.json`,
    '/api/catalog/publications',
    '/api/submit/publication',
    '/api/submit/report',
  ];
  it.each(routes)('preflight %s', async (path) => {
    const h = new Harness();
    const res = await h.call(path, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.org', 'Access-Control-Request-Method': path.includes('submit') ? 'POST' : 'GET' },
    });
    expect(res.status).toBe(204);
    expectCors(res);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain(path.includes('submit') ? 'POST' : 'GET');
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
    expect(h.sb.requests).toHaveLength(0);
  });

  it('HTML pages carry CSP, nosniff, and no-referrer', async () => {
    const h = new Harness();
    const res = await h.call('/reader');
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("img-src 'self' blob:");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
  });

  it('API errors carry CORS and a sandbox CSP', async () => {
    const h = new Harness();
    const res = await h.call('/api/publications/XYZ/sources');
    expect(res.status).toBe(400);
    expectCors(res);
    expect(res.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect((await errorBody(res)).code).toBe('invalid_id');
  });
});

describe('lookups', () => {
  it('sources: descriptors, empty list, method rules, 503', async () => {
    const h = new Harness();
    h.sb.rpc.lookup_sources = (p) => ({ body: { descriptors: p.get('id') === ID_A ? ['https://a.example/sci/archive.json'] : [] } });
    const res = await h.call(`/api/publications/${ID_A}/sources`);
    expect(res.status).toBe(200);
    expectCors(res);
    expect(await res.json()).toEqual({ descriptors: ['https://a.example/sci/archive.json'] });
    const call = h.sb.rpcCalls('lookup_sources')[0];
    expect(call?.headers.get('Accept-Profile')).toBe('sciscape_worker_v1');
    expect(call?.headers.get('apikey')).toBe(ANON);
    expect(await (await h.call(`/api/publications/${'b'.repeat(64)}/sources`)).json()).toEqual({ descriptors: [] });
    expect((await h.call(`/api/publications/${ID_A}/sources`, { method: 'POST' })).status).toBe(405);
    h.sb.rpc.lookup_sources = () => ({ status: 500, body: { message: 'relation "x" does not exist' } });
    const failed = await h.call(`/api/publications/${'c'.repeat(64)}/sources`);
    expect(failed.status).toBe(503);
    expectCors(failed);
    const e = await errorBody(failed);
    expect(e.retryable).toBe(true);
    expect(JSON.stringify(e)).not.toContain('relation');
  });

  it('timestamps: octet-stream bytes, 404, 503', async () => {
    const h = new Harness();
    const bytes = new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]);
    h.sb.rpc.timestamp_file = () => ({ body: Buffer.from(bytes).toString('base64') });
    const res = await h.call(`/api/publications/${ID_A}/timestamps`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expectCors(res);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    h.sb.rpc.timestamp_file = () => ({ body: null });
    expect((await h.call(`/api/publications/${'b'.repeat(64)}/timestamps`)).status).toBe(404);
    h.sb.rpc.timestamp_file = () => new Error('down');
    expect((await h.call(`/api/publications/${'c'.repeat(64)}/timestamps`)).status).toBe(503);
  });

  it('revocation: JSON record, octet-stream signature, 404s, 400 for bad x', async () => {
    const h = new Harness();
    h.sb.rpc.revocation_file = (p) => {
      if (p.get('x') !== KEY_X) return { body: null };
      return { body: Buffer.from(p.get('file') === 'revocation.json' ? '{"schema":"sci-revocation/0.1"}' : 'sig').toString('base64') };
    };
    const record = await h.call(`/api/keys/${KEY_X}/revocation/revocation.json`);
    expect(record.status).toBe(200);
    expect(record.headers.get('Content-Type')).toBe('application/json');
    expect(await record.text()).toBe('{"schema":"sci-revocation/0.1"}');
    const sig = await h.call(`/api/keys/${KEY_X}/revocation/revocation.json.sig`);
    expect(sig.headers.get('Content-Type')).toBe('application/octet-stream');
    const other = `${'b'.repeat(42)}A`;
    expect((await h.call(`/api/keys/${other}/revocation/revocation.json`)).status).toBe(404);
    expect((await h.call(`/api/keys/${KEY_X}/revocation/manifest.json`)).status).toBe(404);
    expect((await h.call('/api/keys/short/revocation/revocation.json')).status).toBe(400);
    // Non-canonical final character (low bits set).
    expect((await h.call(`/api/keys/${'a'.repeat(42)}B/revocation/revocation.json`)).status).toBe(400);
  });
});

describe('catalog proxy', () => {
  it('forwards GET with forced profile, anon key, and the unchanged query string', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [{ id: ID_A }], headers: { 'Content-Range': '0-0/1', 'X-Internal': 'secret' } });
    const query = '?select=id,title&search_text=plfts(simple).neural%20decoding&order=accepted_at.desc,id.desc&limit=20';
    const res = await h.call(`/api/catalog/publications${query}`, {
      headers: {
        'Accept-Profile': 'sciscape_private',
        'Content-Profile': 'sciscape_private',
        Authorization: 'Bearer stolen',
        Cookie: 'a=b',
        Prefer: 'count=exact, return=representation, tx=commit',
      },
    });
    expect(res.status).toBe(200);
    expectCors(res);
    expect(res.headers.get('Content-Range')).toBe('0-0/1');
    expect(res.headers.get('X-Internal')).toBeNull();
    const call = h.sb.catalogCalls('publications')[0];
    expect(call?.url.search).toBe(query);
    expect(call?.headers.get('Accept-Profile')).toBe('sciscape_catalog_v1');
    expect(call?.headers.get('Content-Profile')).toBeNull();
    expect(call?.headers.get('Authorization')).toBeNull();
    expect(call?.headers.get('Cookie')).toBeNull();
    expect(call?.headers.get('apikey')).toBe(ANON);
    expect(call?.headers.get('Prefer')).toBe('count=exact');
  });

  it('allows HEAD and denies writes with 405', async () => {
    const h = new Harness();
    const head = await h.call('/api/catalog/totals', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(h.sb.catalogCalls('totals')[0]?.method).toBe('HEAD');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await h.call('/api/catalog/publications', { method, body: method === 'DELETE' ? null : '{}' });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
      expectCors(res);
    }
    expect(h.sb.requests.filter((r) => r.method !== 'GET' && r.method !== 'HEAD')).toHaveLength(0);
  });

  it('exposes only the allowlisted catalog views', async () => {
    const h = new Harness();
    for (const path of [
      '/api/catalog/signing_keys',
      '/api/catalog/catalog_entries',
      '/api/catalog/rpc',
      '/api/catalog/rpc/lookup_sources',
      '/api/catalog/',
      '/api/catalog/publications/x',
    ]) {
      const res = await h.call(path);
      expect(res.status, path).toBe(404);
    }
    expect(h.sb.requests).toHaveLength(0);
  });

  it('passes PostgREST 4xx errors and sanitizes 5xx', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({
      status: 400,
      body: { code: 'PGRST100', message: 'failed to parse filter', details: null, hint: null },
    });
    const bad = await h.call('/api/catalog/publications?id=zz.1');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { code: string }).code).toBe('PGRST100');
    h.sb.catalog.publications = () => ({ status: 500, body: { message: 'connection to 10.0.0.5 refused' } });
    const failed = await h.call('/api/catalog/publications');
    expect(failed.status).toBe(503);
    expectCors(failed);
    expect(await failed.text()).not.toContain('10.0.0.5');
  });

  it('names statement timeouts instead of reporting a generic outage', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({
      status: 500,
      body: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null },
    });
    const res = await h.call('/api/catalog/publications?select=id,campaign_activity_at');
    expect(res.status).toBe(504);
    expect(res.headers.get('Retry-After')).toBe('30');
    expectCors(res);
    const body = (await res.json()) as { code: string; message: string; hint: string };
    expect(body.code).toBe('57014');
    expect(body.message).toContain('statement timeout');
    expect(body.hint).toContain('narrow the query');
    h.sb.catalog.publications = () => ({ status: 503, body: { code: 'PGRST000', message: 'pool timeout 10.0.0.5' } });
    const down = await h.call('/api/catalog/publications');
    expect(down.status).toBe(503);
    expect(down.headers.get('Retry-After')).toBe('30');
    expect(((await down.json()) as { code: string }).code).toBe('PGRST000');
  });
  it('maps HEAD statement timeouts from Proxy-Status without a response body', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({
      status: 500,
      headers: { 'Proxy-Status': 'PostgREST; error=57014' },
    });
    const res = await h.call('/api/catalog/publications?select=id', { method: 'HEAD' });
    expect(res.status).toBe(504);
    expect(res.headers.get('Retry-After')).toBe('30');
    expectCors(res);
    expect(await res.text()).toBe('');
  });
});

describe('submission forwarding', () => {
  it('adds the gateway secret and client IP from CF-Connecting-IP, ignoring spoofed forwarding headers', async () => {
    const h = new Harness();
    h.sb.functions['submit-publication'] = () => ({ status: 201, body: { id: ID_A, status: 'accepted' } });
    const body = JSON.stringify({ id: ID_A, descriptors: ['https://a.example/sci/archive.json'] });
    const res = await h.call('/api/submit/publication', {
      method: 'POST',
      body,
      ip: '203.0.113.7',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.1',
        'X-Real-IP': '10.0.0.2',
        Forwarded: 'for=10.0.0.3',
        'True-Client-IP': '10.0.0.4',
        'X-Sciscape-Client-IP': '10.0.0.5',
        'X-Sciscape-Gateway-Secret': 'guess',
        Cookie: 'session=1',
        Authorization: 'Bearer x',
      },
    });
    expect(res.status).toBe(201);
    expectCors(res);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const call = h.sb.requests.find((r) => r.url.pathname === '/functions/v1/submit-publication');
    expect(call?.method).toBe('POST');
    expect(call?.body).toBe(body);
    expect(call?.headers.get('X-Sciscape-Gateway-Secret')).toBe(SECRET);
    expect(call?.headers.get('X-Sciscape-Client-IP')).toBe('203.0.113.7');
    expect(call?.headers.get('Content-Type')).toBe('application/json');
    for (const name of ['X-Forwarded-For', 'X-Real-IP', 'Forwarded', 'True-Client-IP', 'Cookie', 'Authorization', 'CF-Connecting-IP']) {
      expect(call?.headers.get(name), name).toBeNull();
    }
  });

  it('maps every submit route to its function', async () => {
    const h = new Harness();
    const map = {
      publication: 'submit-publication',
      key_revocation: 'submit-key-revocation',
      timestamp: 'submit-timestamp',
      report: 'submit-report',
    };
    for (const [route, fn] of Object.entries(map)) {
      h.sb.functions[fn] = () => ({ status: 202, body: { ok: true } });
      const res = await h.call(`/api/submit/${route}`, {
        method: 'POST',
        body: 'x',
        ip: '198.51.100.1',
        headers: { 'Content-Type': 'multipart/form-data; boundary=b' },
      });
      expect(res.status, route).toBe(202);
    }
    expect((await h.call('/api/submit/other', { method: 'POST', ip: '1.2.3.4' })).status).toBe(404);
  });

  it('passes function errors and Retry-After through; hides platform failures', async () => {
    const h = new Harness();
    h.sb.functions['submit-publication'] = () => ({
      status: 429,
      headers: { 'Retry-After': '1' },
      body: { error: { code: 'rate_limited', message: 'Slow down', retryable: true } },
    });
    const limited = await h.call('/api/submit/publication', { method: 'POST', body: '{}', ip: '203.0.113.7' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('1');
    expectCors(limited);
    h.sb.functions['submit-publication'] = () => ({
      status: 502,
      raw: '<html>Bad gateway</html>',
      headers: { 'Content-Type': 'text/html' },
    });
    const broken = await h.call('/api/submit/publication', { method: 'POST', body: '{}', ip: '203.0.113.7' });
    expect(broken.status).toBe(503);
    expect(await broken.text()).not.toContain('<html>');
    h.sb.functions['submit-publication'] = () => new Error('connect ECONNREFUSED');
    expect((await h.call('/api/submit/publication', { method: 'POST', body: '{}', ip: '203.0.113.7' })).status).toBe(503);
  });

  it('rejects other methods, oversized bodies, and requests without a client IP', async () => {
    const h = new Harness();
    const get = await h.call('/api/submit/publication');
    expect(get.status).toBe(405);
    expect(get.headers.get('Allow')).toBe('POST, OPTIONS');
    const big = await h.call('/api/submit/publication', { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1), ip: '203.0.113.7' });
    expect(big.status).toBe(413);
    expectCors(big);
    const noIp = await h.call('/api/submit/publication', { method: 'POST', body: '{}' });
    expect(noIp.status).toBe(503);
    expect(h.sb.requests).toHaveLength(0);
    h.env = { ...h.env, SCISCAPE_GATEWAY_SECRET: '' };
    expect((await h.call('/api/submit/publication', { method: 'POST', body: '{}', ip: '203.0.113.7' })).status).toBe(503);
    expect(h.sb.requests).toHaveLength(0);
  });
});

describe('robots and static fallbacks', () => {
  it('robots.txt allows Googlebot and OAI-SearchBot and advertises the sitemap', async () => {
    const h = new Harness();
    const text = await (await h.call('/robots.txt')).text();
    expect(text).toMatch(/User-agent: Googlebot\nAllow: \//);
    expect(text).toMatch(/User-agent: OAI-SearchBot\nAllow: \//);
    expect(text).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
    expect(text).not.toMatch(/Disallow: \/reader/);
    expect(text).not.toMatch(/Disallow: \/p\//);
    expect(h.sb.requests).toHaveLength(0);
  });

  it('keeps publication discovery crawlable while blocking search and filter combinations for every crawler group', async () => {
    const h = new Harness();
    const robots = await (await h.call('/robots.txt')).text();
    const groups = robots.split('\n\n').filter((group) => group.includes('User-agent:'));
    expect(groups).toHaveLength(3);
    for (const group of groups) {
      // All groups allow /; longer Disallow patterns take precedence. Interpret
      // robots wildcards against real URLs so a broad query-string ban cannot
      // silently break pagination or versioned assets.
      expect(group.match(/^Allow: .*$/gm)).toEqual(['Allow: /']);
      const denied = [...group.matchAll(/^Disallow: (.+)$/gm)].map((match) => {
        const pattern = (match[1] ?? '')
          .split('*')
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*');
        return new RegExp(`^${pattern}`);
      });
      const mayCrawl = (url: string): boolean => !denied.some((rule) => rule.test(url));
      for (const url of [
        '/',
        '/?range=all',
        '/?range=all&cursor=eyJ2IjoxfQ',
        '/?cursor=eyJ2IjoxfQ&range=all',
        `/p/${'a'.repeat(64)}`,
        '/reader?sha=abc',
        '/sitemap.xml',
        '/sitemaps/publications-0.xml',
        '/assets/home.js?v=abc',
        '/assets/style.css?v=abc',
      ]) {
        expect(mayCrawl(url), `${group.split('\n').find((line) => line.startsWith('User-agent:'))}: ${url}`).toBe(true);
      }
      for (const url of [
        '/?q=neural',
        '/?range=all&q=neural&cursor=abc',
        '/?tag=eeg',
        '/?range=all&tag=eeg&tag=decoding&cursor=abc',
        '/?scheme=arxiv&code=cs.AI',
        '/?code=cs.AI&scheme=arxiv',
        '/?publisher=Claire',
        '/?domain=lab.example',
        '/?account=domain%3Alab.example',
        '/?range=all&account=github%3Aorbitlab',
        '/?key=abc',
        '/?prefix=abc',
        '/?subject=arxiv%3Acs.AI',
        '/?add_tag=eeg',
        '/?sort=cited',
        '/?range=all&sort=rated',
        '/?range=24h',
        '/?range=7d&cursor=abc',
        '/api/catalog/publications',
        '/api/submit/publication',
      ]) {
        expect(mayCrawl(url), url).toBe(false);
      }
    }
  });

  it('unknown paths fall back to assets, then a 404 page', async () => {
    const h = new Harness();
    h.env = { ...h.env, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) } };
    const res = await h.call('/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('text/html');
  });
});
