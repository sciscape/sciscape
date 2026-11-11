// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderJournal } from '../../src/html/journal.ts';
import { ISSUES } from '../../src/journal/issues.ts';
import { journalIssue, journalPage } from '../../src/routes/journal.ts';
import { Harness, ORIGIN } from '../helpers.ts';

const parse = (markup: string) => new DOMParser().parseFromString(markup, 'text/html');

describe('journal Markdown', () => {
  it('escapes raw HTML, drops images and unsafe links, and marks external links', () => {
    const doc = parse(
      renderJournal(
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

describe('journal issues', () => {
  it('lists issues newest first with unique slugs', () => {
    expect(ISSUES.length).toBeGreaterThan(0);
    expect(new Set(ISSUES.map((issue) => issue.slug)).size).toBe(ISSUES.length);
    const dates = ISSUES.map((issue) => issue.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(journalIssue('')).toBe(ISSUES[0]);
    expect(journalIssue('no-such-issue')).toBeUndefined();
  });

  for (const issue of ISSUES) {
    it(`${issue.slug}: links publications by full ID and resolves every fragment`, () => {
      const doc = parse(journalPage('https://sciscape.test', 'test', issue));
      expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://sciscape.test/journal/${issue.slug}`);
      const publications = [...doc.querySelectorAll('.readme a[href^="/p/"]')];
      expect(publications.length).toBeGreaterThan(0);
      for (const link of publications) expect(link.getAttribute('href')).toMatch(/^\/p\/[0-9a-f]{64}$/);
      for (const link of doc.querySelectorAll('.readme a[href^="#"]')) {
        expect(doc.getElementById((link.getAttribute('href') ?? '').slice(1)), link.getAttribute('href') ?? '').not.toBeNull();
      }
    });
  }
});

describe('GET /journal', () => {
  it('serves the newest issue and each issue by slug, without backend configuration', async () => {
    const h = new Harness();
    h.env = { PUBLIC_ORIGIN: ORIGIN };
    for (const path of ['/journal', '/journal/', `/journal/${ISSUES[0]?.slug}`]) {
      for (const method of ['GET', 'HEAD']) {
        const res = await h.call(path, { method });
        expect(res.status, `${method} ${path}`).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('text/html');
        expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
        const body = await res.text();
        if (method === 'GET') expect(body).toContain(`<link rel="canonical" href="${ORIGIN}/journal/${ISSUES[0]?.slug}">`);
        else expect(body).toBe('');
      }
    }
    expect((await h.call('/journal', { method: 'POST' })).status).toBe(405);
    expect((await h.call('/journal/no-such-issue')).status).toBe(404);
  });
});
