// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderProtocol } from '../../src/html/protocol.ts';
import { protocolPage } from '../../src/routes/protocol.ts';
import { PINNED_PROTOCOL_URL } from '../../src/shared/protocol.ts';
import source from '../../src/vendor/protocol/README.md';

describe('protocol Markdown', () => {
  it('resolves every section link and pins relative file links', () => {
    const doc = new DOMParser().parseFromString(renderProtocol(source).body.value, 'text/html');
    const fragments = [...doc.querySelectorAll('a[href^="#"]')];
    expect(fragments.length).toBeGreaterThan(20);
    for (const link of fragments) {
      const id = decodeURIComponent((link.getAttribute('href') ?? '').slice(1));
      expect(doc.getElementById(id), id).not.toBeNull();
    }
    const license = doc.querySelector('a[href$="sci-baseline-LICENSE.txt"]');
    expect(license?.getAttribute('href')).toBe(new URL('sci-baseline-LICENSE.txt', PINNED_PROTOCOL_URL).href);
    expect(doc.querySelector('td br')).not.toBeNull();
  });

  it('escapes raw HTML and unsafe links while retaining code, tables, and unique headings', () => {
    const output = renderProtocol(
      `# Same\n\n# Same\n\n<script>alert(1)</script>\n\n<a href="javascript:alert(1)">bad</a>\n\n[bad](javascript:alert(1))\n\n![image](https://example.org/image.png)\n\n| Field | Value |\n| --- | --- |\n| x | a<br><br>b |\n\n\`\`\`json\n{"ok":true}\n\`\`\``,
    ).body.value;
    const doc = new DOMParser().parseFromString(output, 'text/html');
    expect(doc.querySelector('script, img, a[href^="javascript:"]')).toBeNull();
    expect(doc.querySelector('pre code')?.textContent).toContain('{"ok":true}');
    expect(doc.querySelectorAll('td br')).toHaveLength(2);
    expect([...doc.querySelectorAll('h1')].map((heading) => heading.id)).toEqual(['same', 'same-1']);
  });

  it('renders collapsible contents with every section and subsection linked to its heading', () => {
    const doc = new DOMParser().parseFromString(protocolPage('https://sciscape.test', 'test'), 'text/html');
    const links = [...doc.querySelectorAll('nav[aria-label="Protocol table of contents"] a')];
    const headings = [...doc.querySelectorAll('.readme :is(h2,h3,h4,h5,h6)')];
    expect(links.length).toBeGreaterThan(35);
    expect(links.map((link) => link.textContent)).toEqual(headings.map((heading) => heading.textContent));
    for (const link of links) {
      const target = doc.getElementById((link.getAttribute('href') ?? '').slice(1));
      expect(target?.tagName).toMatch(/^H[2-6]$/);
      expect(target?.textContent).toBe(link.textContent);
    }
    expect(doc.querySelector('.protocol-source > a + nav')).not.toBeNull();
    expect(doc.querySelector('.protocol-contents summary')?.textContent).toBe('Contents');
    expect(doc.querySelector('.protocol-contents details')?.hasAttribute('open')).toBe(false);
    expect(doc.querySelectorAll('.protocol-contents details > ol > li')).toHaveLength(10);
    expect(doc.querySelector('.protocol-contents li > ol > li > ol a[href="#521-signed-claim"]')).not.toBeNull();
  });

  it('preserves heading hierarchy and uses unique IDs for repeated section titles', () => {
    const rendered = renderProtocol('# Title\n\n## Same\n\n### Subsection\n\n#### Detail\n\n## Same');
    expect(rendered.sections).toEqual([
      {
        id: 'same',
        text: 'Same',
        children: [{ id: 'subsection', text: 'Subsection', children: [{ id: 'detail', text: 'Detail', children: [] }] }],
      },
      { id: 'same-1', text: 'Same', children: [] },
    ]);
    const doc = new DOMParser().parseFromString(rendered.body.value, 'text/html');
    for (const section of rendered.sections) expect(doc.getElementById(section.id)?.textContent).toBe(section.text);
  });
});
