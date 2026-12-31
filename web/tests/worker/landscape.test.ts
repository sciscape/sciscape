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
import { catalogRow, Harness, ID_A, ID_B, ID_C, ORIGIN } from '../helpers.ts';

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
  it('opens the front page on the issue contents, the Gaia scorecard and moving campaigns from the issue itself', async () => {
    const h = new Harness();
    const doc = parse(await (await h.call('/')).text());
    const journal = doc.querySelector('#content > section.journal');
    expect(journal?.querySelector('a.journal-name')?.getAttribute('href')).toBe('/landscape');
    const contents = [...(journal?.querySelectorAll('.journal-contents li a') ?? [])];
    expect(contents).toHaveLength(5);
    expect(contents[0]?.textContent).toBe("Gaia's new data undo the closest known stellar flyby of the Sun");
    expect(contents[0]?.getAttribute('href')).toBe('/p/9b6980c485d6a3db27dd9388a2afec9c029e413bc416f1e489001511e79d2d0f');
    expect(journal?.querySelector('.journal-more')?.textContent).toContain('the Gaia DR4 scorecard (22 sealed predictions)');
    const rail = doc.querySelector('aside.front-rail');
    expect(rail?.querySelector('.score-bar')?.getAttribute('aria-label')).toBe('7 held, 1 mixed, 8 failed, 6 to come');
    expect(rail?.querySelector('.moving-list .moving-converging')?.textContent).toBe('Close to an answer');
    expect(rail?.querySelector('.help-card a[href="/calls"]')).not.toBeNull();
    expect(doc.querySelector('.about-sidebar .landscape-card')).toBeNull();
    // Phones read the issue, then the feed; the rail follows the papers.
    expect(doc.querySelector('#content + .campaign-mobile > .help-card')).not.toBeNull();
    // Filtered pages have no contents block, so the compact banner stays.
    const filtered = parse(await (await h.call('/?q=decoding')).text());
    expect(filtered.querySelector('section.journal')).toBeNull();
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

describe('Front page ranking', () => {
  it('opens on the week’s most interesting papers with Latest one tab away', async () => {
    const h = new Harness();
    const ranked = [
      catalogRow(ID_B, { title: 'Rated higher', sort_value: 12 }),
      catalogRow(ID_C, { title: 'Rated lower but voted', sort_value: 4, upvotes: 6, downvotes: 0 }),
    ];
    h.sb.rpc.search_catalog = (p) => ({ body: JSON.parse(p.get('p') ?? '{}').sort === 'rated' ? ranked : [catalogRow(ID_A)] });
    const doc = parse(await (await h.call('/')).text());
    expect(doc.querySelector<HTMLInputElement>('#feed-interesting')?.checked).toBe(true);
    const titles = [...doc.querySelectorAll('.feed-panel-interesting .front-row-title')].map((a) => a.textContent);
    expect(titles).toEqual(['Rated lower but voted', 'Rated higher']);
    expect(doc.querySelector('.feed-panel-interesting .chip')?.textContent).toBe('Discovery score 4/20');
    expect(doc.querySelector(`.feed-panel-latest #publications [data-id="${ID_A}"]`)).not.toBeNull();
    expect(doc.querySelectorAll('.just-in .ticker-list')).toHaveLength(0);
  });
});

describe('Landscape verdict on campaigns', () => {
  it('carries the editors’ phase, open question and deciding test for a covered campaign', async () => {
    const { landscapeCampaign } = await import('../../src/html/landscape-digest.ts');
    const { landscapeVerdict } = await import('../../src/routes/campaign-map.ts');
    const covered = landscapeCampaign('eea431f0a6a19dfae4ce3c15b8d50170c617e596c8ddf97c25bbafcd0631c0aa');
    if (!covered) throw new Error('campaign not covered');
    expect(covered.campaign.phase).toBe('converging');
    expect(covered.campaign.outcomes.map((o) => o.if)).toEqual(['Lagged tuning suffices', 'Extra population dynamics in humans']);
    const doc = parse(String(landscapeVerdict(covered.campaign, 'Issue 2')));
    expect(doc.querySelector('.lv-phase')?.textContent).toBe('Converging');
    expect(doc.querySelector('.lv-open')?.textContent).toContain('Still open. Whether human motor cortex carries dynamics');
    expect(doc.querySelectorAll('.lv-outcomes li')).toHaveLength(2);
    expect(landscapeCampaign('0'.repeat(64))).toBeNull();
  });
});
