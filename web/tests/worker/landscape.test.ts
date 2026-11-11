// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { landscapeCard, renderLandscapeMarkdown } from '../../src/html/landscape.ts';
import { squarify } from '../../src/html/landscape-figures.ts';
import { publishingSidebar } from '../../src/html/layout.ts';
import { ISSUES } from '../../src/landscape/issues.ts';
import { landscapeIssue, landscapePage } from '../../src/routes/landscape.ts';
import { Harness, ORIGIN } from '../helpers.ts';

const parse = (markup: string) => new DOMParser().parseFromString(markup, 'text/html');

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

describe('Landscape issues', () => {
  it('lists issues newest first with unique slugs, unique field keys, and a bundled PDF', () => {
    expect(ISSUES.length).toBeGreaterThan(0);
    expect(new Set(ISSUES.map((issue) => issue.slug)).size).toBe(ISSUES.length);
    const dates = ISSUES.map((issue) => issue.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(landscapeIssue('')).toBe(ISSUES[0]);
    expect(landscapeIssue('no-such-issue')).toBeUndefined();
    for (const issue of ISSUES) {
      expect(new Set(issue.fields.map((field) => field.key)).size).toBe(issue.fields.length);
      expect(existsSync(join(dirname(fileURLToPath(import.meta.url)), '../../public', issue.pdf)), issue.pdf).toBe(true);
    }
  });

  for (const issue of ISSUES) {
    it(`${issue.slug}: shows every featured field with titled, dated papers and links by full ID`, () => {
      const doc = parse(landscapePage(ORIGIN, 'test', issue));
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/landscape/${issue.slug}`);
      expect(doc.querySelector('meta[name="robots"]')).toBeNull();
      const featured = issue.fields.filter((field) => field.picks);
      expect([...doc.querySelectorAll('.landscape-field')].map((section) => section.id)).toEqual(featured.map((field) => field.key));
      const papers = [...doc.querySelectorAll('.landscape-paper')];
      expect(papers).toHaveLength(featured.reduce((n, field) => n + (field.picks?.length ?? 0), 0));
      for (const card of papers) {
        expect(card.querySelector('h3 a')?.getAttribute('href')).toMatch(/^\/p\/[0-9a-f]{64}$/);
        expect(card.querySelector('.landscape-meta time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(card.querySelector('.landscape-result')?.textContent?.length).toBeGreaterThan(40);
      }
      for (const link of doc.querySelectorAll('.landscape-essay a[href^="/p/"]')) {
        expect(link.getAttribute('href')).toMatch(/^\/p\/[0-9a-f]{64}$/);
      }
      expect(doc.querySelectorAll('.landscape-essay')).toHaveLength(issue.essays.length);
      expect(doc.querySelector(`a[href="${issue.pdf}"][download]`)).not.toBeNull();
      expect(doc.querySelector('.landscape-filters [aria-current="page"]')?.textContent).toBe('All fields');
    });

    it(`${issue.slug}: filters to one field, without essays, and keeps the canonical URL`, () => {
      const field = issue.fields.find((candidate) => candidate.picks);
      if (!field) throw new Error('no featured field');
      const doc = parse(landscapePage(ORIGIN, 'test', issue, field.key));
      expect([...doc.querySelectorAll('.landscape-field')].map((section) => section.id)).toEqual([field.key]);
      expect(doc.querySelector('.landscape-essays')).toBeNull();
      expect(doc.querySelector('.landscape-filters [aria-current="page"]')?.textContent).toBe(field.short);
      expect(doc.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${ORIGIN}/landscape/${issue.slug}`);
      // An unknown field shows the whole issue.
      expect(parse(landscapePage(ORIGIN, 'test', issue, 'no-such-field')).querySelectorAll('.landscape-field').length).toBeGreaterThan(1);
    });
  }

  it('previews the newest issue in the publishing sidebar', () => {
    const card = parse(landscapeCard().value);
    expect(card.querySelector('a[href="/landscape"]')).not.toBeNull();
    expect(card.querySelector(`a[href="${ISSUES[0]?.pdf}"]`)).not.toBeNull();
    expect(parse(publishingSidebar(ORIGIN).value).querySelector('.about-sidebar .landscape-card')).not.toBeNull();
  });
});

describe('GET /landscape', () => {
  it('serves the newest issue and each issue by slug, without backend configuration', async () => {
    const h = new Harness();
    h.env = { PUBLIC_ORIGIN: ORIGIN };
    const slug = ISSUES[0]?.slug;
    for (const path of ['/landscape', '/landscape/', `/landscape/${slug}`, `/landscape/${slug}?field=connectomics`]) {
      for (const method of ['GET', 'HEAD']) {
        const res = await h.call(path, { method });
        expect(res.status, `${method} ${path}`).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('text/html');
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
        const body = await res.text();
        if (method === 'GET') expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/landscape/${slug}">`);
        else expect(body).toBe('');
      }
    }
    expect((await h.call('/landscape', { method: 'POST' })).status).toBe(405);
    expect((await h.call('/landscape/no-such-issue')).status).toBe(404);
  });
});

describe('Landscape figures', () => {
  it('squarifies areas proportionally and inside the box without overlap', () => {
    const values = [5491, 1480, 1257, 1217, 1094, 1073, 690, 217, 206, 136];
    const boxes = squarify(values, { x: 0, y: 0, w: 1000, h: 400 });
    const total = values.reduce((a, b) => a + b, 0);
    expect(boxes).toHaveLength(values.length);
    for (const [i, box] of boxes.entries()) {
      expect((box.w * box.h) / (1000 * 400)).toBeCloseTo((values[i] ?? 0) / total, 6);
      expect(box.x).toBeGreaterThanOrEqual(-1e-9);
      expect(box.y).toBeGreaterThanOrEqual(-1e-9);
      expect(box.x + box.w).toBeLessThanOrEqual(1000 + 1e-6);
      expect(box.y + box.h).toBeLessThanOrEqual(400 + 1e-6);
      for (const other of boxes.slice(i + 1)) {
        const overlap =
          Math.max(0, Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x)) *
          Math.max(0, Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y));
        expect(overlap).toBeLessThan(1e-6);
      }
    }
  });

  for (const issue of ISSUES) {
    it(`${issue.slug}: draws one terrain cell per field, linking featured fields, and every pick figure`, () => {
      const doc = parse(landscapePage(ORIGIN, 'test', issue));
      expect(doc.querySelectorAll('.landscape-terrain rect.lt-cell')).toHaveLength(issue.fields.length);
      expect(doc.querySelectorAll('.landscape-terrain a')).toHaveLength(issue.fields.filter((field) => field.picks).length);
      expect(doc.querySelectorAll('.landscape-table-toggle tbody tr')).toHaveLength(issue.fields.length);
      expect(doc.querySelectorAll('.landscape-highlights strong')).toHaveLength(issue.highlights.length);
      const withFigures = issue.fields.flatMap((field) => field.picks ?? []).filter((pick) => pick.figure);
      expect(doc.querySelectorAll('.landscape-pick-figure')).toHaveLength(withFigures.length);
      for (const rect of doc.querySelectorAll('.landscape-pick-figure rect')) {
        const width = Number(rect.getAttribute('width'));
        expect(width).toBeGreaterThanOrEqual(0);
        expect(Number(rect.getAttribute('x')) + width).toBeLessThanOrEqual(issue.fields.length * 100);
      }
      for (const pick of issue.fields.flatMap((field) => field.picks ?? [])) {
        expect(pick.headline.length).toBeGreaterThan(10);
        if (pick.figure?.kind === 'bars') {
          for (const row of pick.figure.rows) {
            expect(row.value).toBeLessThanOrEqual(pick.figure.max);
            if (row.low !== undefined) expect(row.low).toBeLessThanOrEqual(row.value);
          }
        }
      }
      expect(doc.querySelector('[style]')).toBeNull();
    });
  }

  it('lets filtered views highlight the selected field in the terrain', () => {
    const issue = ISSUES[0];
    const field = issue?.fields.find((candidate) => candidate.picks);
    if (!issue || !field) throw new Error('no featured field');
    const doc = parse(landscapePage(ORIGIN, 'test', issue, field.key));
    expect(doc.querySelectorAll('.landscape-terrain .lt-current')).toHaveLength(1);
  });
});
