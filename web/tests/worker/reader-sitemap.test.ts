import { describe, expect, it } from 'vitest';
import { SITEMAP_MAX_URLS } from '../../src/routes/seo.ts';
import { catalogRow, Harness, ID_A, ORIGIN } from '../helpers.ts';

describe('/reader', () => {
  const archive = encodeURIComponent('https://raw.githubusercontent.com/o/r/main/sci/archive.json');

  it('no parameters: 200 shell without metadata, always noindex', async () => {
    const h = new Harness();
    const res = await h.call('/reader');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    const body = await res.text();
    expect(body).toContain('id="reader-app"');
    expect(body).toContain('data-sci-mode="reader"');
    expect(body).toContain('class="header-title" href="/reader">Reader</a>');
    expect(body).not.toContain('og:');
    expect(h.sb.requests).toHaveLength(0);
  });

  it.each([
    ['sha=abc', 'malformed sha'],
    [`sha=${ID_A.toUpperCase()}`, 'uppercase sha'],
    [`sha=sha256:${ID_A}`, 'prefixed sha'],
    [`sha=${ID_A}&sha=${ID_A}`, 'duplicate sha'],
    [`sha=`, 'empty sha'],
    [`archive=${archive}`, 'archive without sha'],
    [`sha=${ID_A}&archive=${encodeURIComponent('http://insecure.example/archive.json')}`, 'http archive'],
    [`sha=${ID_A}&archive=${encodeURIComponent('/relative/archive.json')}`, 'relative archive'],
    [`sha=${ID_A}&archive=${encodeURIComponent('javascript:alert(1)')}`, 'javascript archive'],
    [`sha=${ID_A}&archive=${encodeURIComponent('https://user:pw@a.example/x.json')}`, 'credentials'],
    [`sha=${ID_A}&archive=${archive}&archive=${archive}`, 'duplicate archive'],
    [`sha=${ID_A}&utm_source=x`, 'unsupported parameter'],
    ['id=x', 'unsupported parameter only'],
  ])('rejects %s (%s) with 400', async (query) => {
    const h = new Harness();
    const res = await h.call(`/reader?${query}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(h.sb.requests).toHaveLength(0);
  });

  it('resolves a unique prefix and preserves explicit archives before checking the full ID', async () => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches: [{ id: ID_A }], has_more: false } });
    const res = await h.call(`/reader?sha=${ID_A.slice(0, 12)}&archive=lab.example&archive=backup.example`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/reader?sha=${ID_A}&archive=lab.example&archive=backup.example`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each([
    [404, [], false, 'No publication matches'],
    [409, [{ id: ID_A }], true, 'Enter a longer prefix'],
  ] as const)('returns an actionable prefix error (%s)', async (status, matches, hasMore, message) => {
    const h = new Harness();
    h.sb.rpc.prefix_lookup = () => ({ body: { matches, has_more: hasMore } });
    const res = await h.call(`/reader?sha=${ID_A.slice(0, 12)}`);
    expect(res.status).toBe(status);
    const body = await res.text();
    expect(body).toContain('data-reader-error');
    expect(body).toContain(message);
    expect(body).toContain('id="reader-app"');
  });

  it('uses the catalog publication view at the reader URL', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [catalogRow(ID_A, { title: 'Shared title' })] });
    const res = await h.call(`/reader?sha=${ID_A}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('<h1>Shared title</h1>');
    expect(body).toContain('id="votes"');
    expect(body).toContain('data-sci-mode="reader"');
    expect(body).toContain('class="header-title" href="/reader">Reader</a>');
    expect(body).not.toContain('Open a publication');
  });

  it.each(['archive.example.org', 'https://archive.example.org/', 'github.com/lab/archive', 'hf.co/datasets/lab/archive'])(
    'accepts shorthand archive %s',
    async (input) => {
      const h = new Harness();
      h.sb.rpc.publication_page_state = () => ({ body: { state: 'unknown' } });
      expect((await h.call(`/reader?sha=${ID_A}&archive=${encodeURIComponent(input)}`)).status).toBe(200);
    },
  );

  it('rejects duplicate archives expressed in different forms', async () => {
    const h = new Harness();
    const res = await h.call(`/reader?sha=${ID_A}&archive=archive.example.org&archive=https://archive.example.org/`);
    expect(res.status).toBe(400);
    expect(h.sb.requests).toHaveLength(0);
  });

  it('checks publication blocks, including for explicit archives', async () => {
    const h = new Harness();
    const states: Record<string, string> = { [ID_A]: 'blocked' };
    h.sb.rpc.publication_page_state = (p) => ({ body: { id: p.get('id'), state: states[p.get('id') ?? ''] ?? 'unknown' } });
    const blocked = await h.call(`/reader?sha=${ID_A}&archive=${archive}`);
    expect(blocked.status).toBe(410);
    expect(blocked.headers.get('X-Robots-Tag')).toBe('noindex');
    const unknown = await h.call(`/reader?sha=${'b'.repeat(64)}&archive=${archive}`);
    expect(unknown.status).toBe(200);
    states[ID_A] = 'lookup_only';
    expect((await h.call(`/reader?sha=${ID_A}`)).status).toBe(200);
  });

  it('returns 503 when the block check is unavailable', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ status: 500, body: {} });
    const res = await h.call(`/reader?sha=${ID_A}`);
    expect(res.status).toBe(503);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
  });
});

describe('sitemaps', () => {
  it('index lists non-empty shards only', async () => {
    const h = new Harness();
    h.sb.rpc.sitemap_shards = () => ({
      body: [
        { part: 0, count: 50000, lastmod: '2026-11-01T00:00:00+00:00' },
        { part: 1, count: 3, lastmod: '2026-11-07T12:00:00+00:00' },
        { part: 2, count: 0, lastmod: null },
      ],
    });
    const res = await h.call('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/xml; charset=utf-8');
    const xml = await res.text();
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${ORIGIN}/sitemaps/publications-0.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemaps/publications-1.xml</loc><lastmod>2026-11-07T12:00:00.000Z</lastmod>`);
    expect(xml).not.toContain('publications-2.xml');
  });

  it('reads each shard in one snapshot and stops at 50,000 URLs', async () => {
    const h = new Harness();
    h.sb.rpc.sitemap_snapshot = (p) => {
      expect(p.get('part')).toBe('0');
      expect(Array.from(p.keys())).toEqual(['part']);
      // Pretend the shard is larger than allowed; the Worker must still cap the output.
      return {
        body: Array.from({ length: SITEMAP_MAX_URLS + 1 }, (_, i) => ({
          id: i.toString(16).padStart(64, '0'),
          accepted_at: '2026-11-07T12:00:00+00:00',
        })),
      };
    };
    const res = await h.call('/sitemaps/publications-0.xml');
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml.match(/<url>/g)).toHaveLength(SITEMAP_MAX_URLS);
    expect(new TextEncoder().encode(xml).length).toBeLessThan(50 * 1024 * 1024);
    expect(h.sb.rpcCalls('sitemap_snapshot')).toHaveLength(1);
    expect(xml).toContain(`<loc>${ORIGIN}/p/${'0'.repeat(64)}</loc>`);
  });

  it('serves a small shard and rejects empty shards, malformed parts, and invalid snapshots', async () => {
    const h = new Harness();
    h.sb.rpc.sitemap_snapshot = (p) => ({ body: p.get('part') === '3' ? [{ id: ID_A, accepted_at: '2026-11-07T12:00:00Z' }] : [] });
    const res = await h.call('/sitemaps/publications-3.xml');
    expect(res.status).toBe(200);
    expect(h.sb.rpcCalls('sitemap_snapshot')).toHaveLength(1);
    expect((await h.call('/sitemaps/publications-4.xml')).status).toBe(404);
    expect((await h.call('/sitemaps/publications-01.xml')).status).toBe(404);
    expect((await h.call('/sitemaps/publications-x.xml')).status).toBe(404);
    h.sb.rpc.sitemap_snapshot = () => ({ body: {} });
    expect((await h.call('/sitemaps/publications-5.xml')).status).toBe(503);
  });

  it('503 when moderation state is unavailable; regenerated after a moderation change', async () => {
    const h = new Harness();
    let ids = [ID_A, 'b'.repeat(64)];
    h.sb.rpc.sitemap_snapshot = () => ({ body: ids.map((id) => ({ id, accepted_at: '2026-11-07T12:00:00Z' })) });
    expect(await (await h.call('/sitemaps/publications-0.xml')).text()).toContain(ID_A);
    ids = ['b'.repeat(64)];
    // Same versions: cached shard.
    expect(await (await h.call('/sitemaps/publications-0.xml')).text()).toContain(ID_A);
    h.sb.rpc.cache_versions = () => ({
      body: { moderation_event_id: 2, latest_admission_at: null, latest_revocation_at: null, latest_claim_check_at: null },
    });
    expect(await (await h.call('/sitemaps/publications-0.xml')).text()).not.toContain(ID_A);
    h.sb.rpc.cache_versions = () => ({ status: 503, body: {} });
    expect((await h.call('/sitemaps/publications-0.xml')).status).toBe(503);
    expect((await h.call('/sitemap.xml')).status).toBe(503);
  });
});
