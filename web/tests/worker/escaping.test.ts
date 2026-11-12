import { describe, expect, it } from 'vitest';
import { escapeHtml, html, safeJson } from '../../src/html/html.ts';
import { ISSUES, issueAsset } from '../../src/landscape/registry.ts';
import { catalogRow, Harness, ID_A } from '../helpers.ts';

const HOSTILE_TITLE = '</title><script>alert("t")</script><img src=x onerror=alert(1)>';
const HOSTILE_ABSTRACT = 'Ends script: </script><script>alert(2)</script> and "quotes" \' &   line sep <!-- comment';
const HOSTILE_KEYWORD = '"><svg onload=alert(3)>';
const HOSTILE_CODE = '"><a href="javascript:alert(4)">x</a>';
const HOSTILE_ACCOUNT = { type: 'domain', id: '"><script>alert(5)</script>' };

function hostileRow(): Record<string, unknown> {
  return catalogRow(ID_A, {
    title: HOSTILE_TITLE,
    abstract: HOSTILE_ABSTRACT,
    keywords: [HOSTILE_KEYWORD],
    categories: [{ scheme: 'arxiv', code: HOSTILE_CODE }],
    admission_accounts: [HOSTILE_ACCOUNT],
    current_accounts: [],
    display: [{ path: 'files/"onmouseover="x.png', caption: '"><script>alert(6)</script>' }],
    descriptors: ['https://archive.example/a.json', 'javascript:alert(7)'],
    source_status: [],
  });
}

/**
 * No executable markup survives outside the JSON-LD block. Because text and attribute values are
 * escaped, every raw `<` starts a real tag and no attribute value contains a raw `"`; so strip
 * quoted values and inspect tag names and attribute names only.
 */
function assertInert(body: string): void {
  const latestIssue = ISSUES[0];
  const allowedImages = latestIssue
    ? [
        `<img src="${issueAsset(latestIssue, latestIssue.module.metadata.card)}" alt="" width="360" height="480">`,
        `<img src="${issueAsset(latestIssue, latestIssue.module.metadata.banner)}" alt="" width="1440" height="480">`,
      ]
    : [];
  const withoutLd = body.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '');
  const tags = withoutLd.match(/<[a-zA-Z][^>]*>/g) ?? [];
  expect(tags.length).toBeGreaterThan(10);
  for (const tag of tags) {
    const bare = tag.replace(/"[^"]*"/g, '""');
    expect(bare, tag).not.toMatch(/\son[a-z]+\s*=/i);
    // Landscape artwork comes from the pinned issue: allow only the exact desktop/mobile image tags.
    const landscapeCover = allowedImages.includes(tag);
    if (!landscapeCover) expect(bare, tag).not.toMatch(/^<(img|iframe|object|embed|svg onload|base|meta http-equiv)/i);
    if (/^<script/i.test(bare)) expect(tag).toMatch(/^<script type="module" src="\/assets\/[a-z]+\.js\?v=[A-Za-z0-9._-]+">$/);
    expect(tag, tag).not.toMatch(/(href|src|action)="\s*(javascript|data|vbscript):/i);
  }
}

describe('escaping primitives', () => {
  it('escapes HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&\``)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;');
    expect(html`<p title="${'"x'}">${'<b>'}</p>`.value).toBe('<p title="&quot;x">&lt;b&gt;</p>');
  });

  it('serializes JSON safely for script blocks', () => {
    const s = safeJson({ t: '</script><!--  &' });
    expect(s).not.toContain('<');
    expect(s).not.toContain('>');
    expect(s).not.toContain('&');
    expect(s).not.toContain(' ');
    expect(JSON.parse(s)).toEqual({ t: '</script><!--  &' });
  });
});

describe('hostile publisher text', () => {
  it('publication page escapes text, attributes, and JSON-LD', async () => {
    const h = new Harness();
    h.sb.rpc.publication_page_state = () => ({ body: { id: ID_A, state: 'catalog' } });
    h.sb.catalog.publications = () => ({ body: [hostileRow()] });
    h.sb.catalog.citations = (p) =>
      p.get('source_id')
        ? { body: [{ position: 0, target: 'javascript:alert(8)', relations: ['uses'], reason: '<script>alert(9)</script>' }] }
        : { body: [] };
    const res = await h.call(`/p/${ID_A}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    assertInert(body);
    expect(body).toContain('&lt;/title&gt;&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;');
    expect(body).toContain('&lt;script&gt;alert(9)&lt;/script&gt;');
    // Exactly one JSON-LD block, which parses back to the visible values.
    const blocks = [...body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    expect(blocks).toHaveLength(1);
    const ld = JSON.parse(blocks[0]?.[1] ?? '') as { name: string; abstract: string; keywords: string[] };
    expect(ld.name).toBe(HOSTILE_TITLE);
    expect(ld.abstract).toBe(HOSTILE_ABSTRACT);
    expect(ld.keywords).toEqual([HOSTILE_KEYWORD]);
    expect(blocks[0]?.[1]).not.toMatch(/<\/?script/i);
    // The title element contains only escaped text.
    expect(/<title>([^<]*)<\/title>/.exec(body)?.[1]).toContain('&lt;/title&gt;');
    // Non-HTTPS descriptors are shown as text, never linked.
    expect(body).not.toContain('href="javascript:alert(7)"');
  });

  it('catalog list escapes rows and data attributes', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [hostileRow()] });
    const body = await (await h.call('/')).text();
    assertInert(body);
    expect(body).toContain('&lt;/script&gt;&lt;script&gt;alert(2)&lt;/script&gt;');
    // Preview data attribute is a single attribute with escaped JSON (javascript: descriptor dropped).
    const attr = /data-sci-descriptors="([^"]*)"/.exec(body)?.[1] ?? '';
    expect(JSON.parse(attr.replace(/&quot;/g, '"'))).toEqual(['https://archive.example/a.json']);
  });

  it('search text, filters, and prefixes are escaped when echoed', async () => {
    const h = new Harness();
    h.sb.catalog.publications = () => ({ body: [] });
    const q = encodeURIComponent('"><script>alert(10)</script>');
    const body = await (await h.call(`/?q=${q}`)).text();
    assertInert(body);
    expect(body).toContain('value="&quot;&gt;&lt;script&gt;alert(10)&lt;/script&gt;"');
    const bad = await (await h.call(`/?scheme=arxiv&code=${encodeURIComponent('<script>alert(11)</script>')}`)).text();
    assertInert(bad);
    const prefix = await (await h.call('/p/%3Cscript%3E')).text();
    assertInert(prefix);
  });
});
