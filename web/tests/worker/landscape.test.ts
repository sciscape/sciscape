// @vitest-environment jsdom
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { landscapeCard, renderLandscapeMarkdown } from '../../src/html/landscape.ts';
import { catalogSidebar } from '../../src/html/layout.ts';
import { ISSUES, issueAsset } from '../../src/landscape/registry.ts';
import { landscapeIssue, landscapePage } from '../../src/routes/landscape.ts';
import { Harness, ORIGIN } from '../helpers.ts';

const parse = (markup: string) => new DOMParser().parseFromString(markup, 'text/html');
const WEB = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** Local copy of a bundle file: source and metadata under src/landscape/issues/<slug>/, assets under public/landscape/<slug>/. */
const localCopy = (slug: string, path: string): string | null =>
  [join(WEB, 'src/landscape/issues', slug, path), join(WEB, 'public/landscape', slug, path)].find((file) => existsSync(file)) ?? null;

describe('Landscape essay Markdown', () => {
  it('escapes raw HTML, drops images and unsafe links, and marks external links', () => {
    const doc = parse(
      renderLandscapeMarkdown(
        '# Same\n\n## Same\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![x](https://example.org/x.png)\n\n[paper](/p/abc) [site](https://example.org/)',
      ).value,
    );
    expect(doc.querySelector('script, img, a[href^="javascript:"]')).toBeNull();
    expect(doc.body.textContent).toContain('<script>alert(1)</script>');
    expect([...doc.querySelectorAll('h1, h2')].map((heading) => heading.id)).toEqual(['same', 'same-1']);
    expect(doc.querySelector('a[href="/p/abc"]')?.classList.contains('external')).toBe(false);
    expect(doc.querySelector('a[href="https://example.org/"]')?.classList.contains('external')).toBe(true);
  });
});

describe('Landscape registry', () => {
  it('lists issues newest first with unique slugs, and chains coverage windows', () => {
    expect(ISSUES.length).toBeGreaterThan(0);
    expect(new Set(ISSUES.map((entry) => entry.slug)).size).toBe(ISSUES.length);
    const slugs = ISSUES.flatMap((entry) => entry.slugs);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const entry of ISSUES) expect(entry.slug).toBe(entry.slugs[0]);
    const dates = ISSUES.map((entry) => entry.module.metadata.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(landscapeIssue('')).toBe(ISSUES[0]);
    expect(landscapeIssue('no-such-issue')).toBeUndefined();
    for (const [index, entry] of ISSUES.entries()) {
      const { covers, date } = entry.module.metadata;
      expect(covers.to).toBe(date);
      expect(covers.from, entry.slug).toBe(ISSUES[index + 1]?.module.metadata.covers.to ?? null);
    }
  });

  it('refuses to serve source or paths outside files/', () => {
    const entry = ISSUES[0];
    if (!entry) throw new Error('no issue');
    expect(() => issueAsset(entry, 'files/issue.ts')).toThrow();
    expect(() => issueAsset(entry, '../secret')).toThrow();
    expect(() => issueAsset(entry, 'manifest.json')).toThrow();
  });

  it('supports nested assets without allowing traversal, URL escapes or TypeScript source', () => {
    const entry = ISSUES[0];
    if (!entry) throw new Error('no issue');
    expect(issueAsset(entry, 'files/figures/detail/chart.svg')).toBe(`/landscape/${entry.slug}/files/figures/detail/chart.svg`);
    for (const path of [
      'files/../secret',
      'files/figures/../../secret',
      'files/./chart.svg',
      'files//chart.svg',
      'files/figures/',
      'files/%2e%2e/secret',
      'files/figures\\chart.svg',
      '/files/chart.svg',
      'files/chart.svg?download=1',
      'files/chart.svg#fragment',
      'files/nested/issue.ts',
      'files/nested/issue.TS',
      'files/nested/issue.tsx',
      'files/nested/issue.mts',
      'files/nested/issue.cts',
    ]) {
      expect(() => issueAsset(entry, path), path).toThrow();
    }
  });
});

for (const entry of ISSUES) {
  const { metadata } = entry.module;

  describe(`Landscape ${entry.slug}: provenance`, () => {
    it('matches its pinned publication: manifest digest, signature, and every file', () => {
      const manifestBytes = readFileSync(join(WEB, 'src/landscape/issues', entry.slug, 'manifest.json'));
      expect(createHash('sha256').update(manifestBytes).digest('hex')).toBe(entry.publicationId);
      const manifest = JSON.parse(manifestBytes.toString('utf8'));
      const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: manifest.public_key.x }, format: 'jwk' });
      const signature = readFileSync(join(WEB, 'src/landscape/issues', entry.slug, 'manifest.json.sig'));
      expect(verify(null, manifestBytes, key, signature)).toBe(true);
      const files = manifest.files as Record<string, { sha256: string; bytes: number }>;
      expect(Object.keys(files)).toContain('files/issue.ts');
      for (const [path, expected] of Object.entries(files)) {
        const local = localCopy(entry.slug, path);
        expect(local, path).not.toBeNull();
        const bytes = readFileSync(local ?? '');
        expect(bytes.length, path).toBe(expected.bytes);
        expect(createHash('sha256').update(bytes).digest('hex'), path).toBe(expected.sha256);
      }
      for (const path of [metadata.pdf, metadata.banner, metadata.card]) expect(Object.keys(files), path).toContain(path);
    });

    it('ships a PDF whose links are public https URLs, never a local preview', () => {
      const pdf = readFileSync(localCopy(entry.slug, metadata.pdf) ?? '').toString('latin1');
      const uris = [...pdf.matchAll(/\/URI\s*\(([^)]*)\)/g)].map((match) => match[1] ?? '');
      expect(uris.length).toBeGreaterThan(0);
      for (const uri of uris) {
        expect(uri, uri).toMatch(/^https:\/\//);
        expect(uri, uri).not.toMatch(/localhost|127\.0\.0\.1|\[::1\]/);
      }
    });
  });

  describe(`Landscape ${entry.slug}: rendering`, () => {
    it('renders every section with dated, fully linked papers and site-supplied identity', () => {
      const doc = parse(landscapePage(ORIGIN, 'test', entry));
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/landscape/${entry.slug}`);
      expect(doc.querySelector('meta[name="robots"]')).toBeNull();
      expect([...doc.querySelectorAll('.landscape-field')].map((section) => section.id)).toEqual(
        metadata.sections.map((section) => section.key),
      );
      for (const card of doc.querySelectorAll('.landscape-paper')) {
        expect(card.querySelector('h3 a')?.getAttribute('href')).toMatch(/^\/p\/[0-9a-f]{64}$/);
        expect(card.querySelector('.landscape-meta time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
      for (const link of doc.querySelectorAll('.landscape a[href^="/p/"]'))
        expect(link.getAttribute('href')).toMatch(/^\/p\/[0-9a-f]{64}$/);
      expect(doc.querySelector(`a[href="/p/${entry.publicationId}"]`)).not.toBeNull();
      expect(doc.body.textContent).toContain(entry.authorName);
      expect(doc.querySelector(`img.landscape-banner[src="${issueAsset(entry, metadata.banner)}"]`)?.getAttribute('alt')).toBe('');
      expect(doc.querySelector(`a[href="${issueAsset(entry, metadata.pdf)}"][download]`)).not.toBeNull();
      expect(doc.querySelector('.landscape-filters [aria-current="page"]')?.textContent).toBe('All fields');
      expect(doc.querySelector('[style]')).toBeNull();
    });

    it('filters to one section with noindex and the canonical URL; unknown sections show everything', () => {
      const section = metadata.sections[0];
      if (!section) throw new Error('no section');
      const doc = parse(landscapePage(ORIGIN, 'test', entry, section.key));
      expect([...doc.querySelectorAll('.landscape-field')].map((node) => node.id)).toEqual([section.key]);
      expect(doc.querySelector('.landscape-filters [aria-current="page"]')?.textContent).toBe(section.label);
      expect(doc.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/landscape/${entry.slug}`);
      expect(parse(landscapePage(ORIGIN, 'test', entry, 'no-such-field')).querySelectorAll('.landscape-field')).toHaveLength(
        metadata.sections.length,
      );
    });

    it('escapes injected context values', () => {
      const hostile = { ...entry, authorName: '<img src=x onerror=alert(1)>', publicationId: '"><script>alert(1)</script>' };
      const doc = parse(landscapePage(ORIGIN, 'test', hostile));
      // The only script is the site's own Landscape enhancement bundle.
      expect([...doc.querySelectorAll('script')].map((script) => script.getAttribute('src'))).toEqual(['/assets/landscape.js?v=test']);
      expect(doc.querySelector('img[onerror]')).toBeNull();
      expect(doc.body.textContent).toContain('<img src=x onerror=alert(1)>');
    });
  });
}

describe('Landscape sidebar card', () => {
  it('leads the front page with the issue and puts the phone extras after the feed', async () => {
    const h = new Harness();
    const doc = parse(await (await h.call('/')).text());
    const lead = doc.querySelector('#content > a.landscape-lead');
    expect(lead?.getAttribute('href')).toBe('/landscape');
    expect(lead?.querySelector('.landscape-lead-title')?.textContent).toBe(ISSUES[0]?.module.metadata.description);
    expect(doc.querySelector('.about-sidebar .landscape-card')).toBeNull();
    expect(doc.querySelector('.about-sidebar .help-card a[href="/calls"]')).not.toBeNull();
    expect(doc.querySelector('.about-sidebar .dr4-banner')?.getAttribute('href')).toBe('/gaia-dr4');
    // Phones read the lead, then the feed; the introduction and side cards follow the papers.
    expect(doc.querySelector('#content + .campaign-mobile > .catalog-intro-mobile + .help-card + .field-activity')).not.toBeNull();
    expect(doc.querySelector('.campaign-mobile .landscape-card-banner')).toBeNull();
    // Filtered pages have no lead, so the compact banner stays.
    const filtered = parse(await (await h.call('/?q=decoding')).text());
    expect(filtered.querySelector('a.landscape-lead')).toBeNull();
    const banner = filtered.querySelector('.campaign-mobile .field-activity + .landscape-card-banner');
    expect(banner?.getAttribute('href')).toBe('/landscape');
    expect(banner?.textContent).toContain('AI-curated journal');
  });

  it('previews the newest issue with a horizontal card linking to the journal', () => {
    const entry = ISSUES[0];
    if (!entry) throw new Error('no issue');
    const card = parse(landscapeCard().value);
    const art = issueAsset(entry, entry.module.metadata.banner);
    expect(card.querySelector(`a.landscape-card-banner[href="/landscape"] img[src="${art}"]`)?.getAttribute('alt')).toBe('');
    expect(card.querySelector('a.landscape-card-banner')?.textContent).toContain('Landscape');
    expect(card.querySelector('.landscape-card-banner-label')?.textContent).toBe(entry.module.metadata.title);
    expect(card.querySelectorAll('a')).toHaveLength(1);
    expect(card.querySelector('p')).toBeNull();
    expect(localCopy(entry.slug, entry.module.metadata.banner)).not.toBeNull();
    expect(parse(catalogSidebar().value).querySelector('.about-sidebar .landscape-card')).not.toBeNull();
  });
});

describe('GET /landscape', () => {
  it('preserves links in the unchanged first PDF through the original monthly URL', async () => {
    const h = new Harness();
    const response = await h.call('/landscape/2026-11?field=physics');
    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/landscape/2026-11-11?field=physics`);
    expect(landscapeIssue('2026-11-11')?.slug).toBe('2026-11-11');
  });

  it('serves the newest issue and each issue by slug, without backend configuration', async () => {
    const h = new Harness();
    h.env = { PUBLIC_ORIGIN: ORIGIN };
    const entry = ISSUES[0];
    if (!entry) throw new Error('no issue');
    const section = entry.module.metadata.sections[0]?.key ?? '';
    for (const path of ['/landscape', '/landscape/', `/landscape/${entry.slug}`, `/landscape/${entry.slug}?field=${section}`]) {
      for (const method of ['GET', 'HEAD']) {
        const res = await h.call(path, { method });
        expect(res.status, `${method} ${path}`).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('text/html');
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
        const body = await res.text();
        if (method === 'GET') expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/landscape/${entry.slug}">`);
        else expect(body).toBe('');
      }
    }
    expect((await h.call('/landscape', { method: 'POST' })).status).toBe(405);
    expect((await h.call('/landscape/no-such-issue')).status).toBe(404);
  });
});
