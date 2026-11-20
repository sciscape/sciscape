// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { imageDimensions, renderableImage, sniffImage } from '../../src/client/images.ts';
import { inlineMetadata } from '../../src/client/math.ts';
import { renderMarkdown, resolveBundleLink } from '../../src/client/render.ts';
import { PNG_1X1 } from './bundle.ts';

const PATHS = new Set(['README.md', 'sci.json', 'files/data.csv', 'files/notes/intro.md', 'files/a b.txt']);

function render(source: string, onOpenPath?: (p: string) => void): HTMLElement {
  const box = document.createElement('div');
  document.body.append(box);
  renderMarkdown(box, source, { base: 'README.md', paths: PATHS, ...(onOpenPath ? { onOpenPath } : {}) });
  return box;
}

describe('README sanitization', () => {
  it('disables raw HTML: tags appear as text, nothing executable is created', () => {
    const box = render(
      '<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n<iframe src="https://evil.example"></iframe>\n\nText <b onclick="x()">bold</b>',
    );
    expect(box.querySelector('script, img, iframe, b')).toBeNull();
    expect(box.textContent).toContain('<script>alert(1)</script>');
    expect(box.innerHTML).not.toMatch(/<(script|img|iframe)/i);
    expect(box.querySelectorAll('[onclick], [onerror]')).toHaveLength(0);
  });

  it('does not create images from Markdown image syntax (no external auto-load)', () => {
    const box = render('![tracker](https://tracker.example/pixel.png)\n\n![local](files/data.csv)');
    expect(box.querySelector('img, picture, source, video, audio')).toBeNull();
    // The image syntax degrades to an ordinary, inert outbound link (never fetched by the page).
    const tracker = box.querySelector('a.external') as HTMLAnchorElement;
    expect(tracker.getAttribute('href')).toBe('https://tracker.example/pixel.png');
    expect(box.querySelector('a.bundle-link')?.getAttribute('data-sci-path')).toBe('files/data.csv');
  });

  it('neutralizes dangerous link schemes', () => {
    const box = render(
      '[a](javascript:alert(1)) [b](data:text/html,<script>x</script>) [c](vbscript:x) [d](file:///etc/passwd) [e](JaVaScRiPt:alert(1))',
    );
    for (const a of Array.from(box.querySelectorAll('a'))) {
      expect(a.getAttribute('href') ?? '').not.toMatch(/^(javascript|data|vbscript|file):/i);
    }
    expect(box.innerHTML).not.toMatch(/href="(javascript|data|vbscript|file):/i);
  });

  it('keeps external links inert and marked, without target or referrer', () => {
    const box = render('[site](https://example.org/x?y=1) <https://auto.example/>');
    const a = box.querySelector('a.external') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('https://example.org/x?y=1');
    expect(a.getAttribute('rel')).toBe('nofollow ugc noopener noreferrer');
    expect(a.getAttribute('target')).toBeNull();
  });

  it('resolves bundle links through verified manifest paths', () => {
    const opened = vi.fn();
    const box = render(
      '[data](files/data.csv) [notes](./files/notes/intro.md#part) [space](files/a%20b.txt) [missing](files/secret.txt) [escape](../outside.txt) [manifest](manifest.json)',
      opened,
    );
    const links = Array.from(box.querySelectorAll<HTMLAnchorElement>('a.bundle-link'));
    expect(links.map((a) => a.dataset.sciPath)).toEqual(['files/data.csv', 'files/notes/intro.md', 'files/a b.txt']);
    links[0]?.click();
    expect(opened).toHaveBeenCalledWith('files/data.csv', links[0]);
    const unresolved = Array.from(box.querySelectorAll('.unresolved-link')).map((s) => s.textContent);
    expect(unresolved).toEqual(['missing', 'escape', 'manifest']);
  });

  it('prefixes ids so publisher content cannot clobber page elements', () => {
    const box = render('# reader-app\n\n[jump](#reader-app)');
    const heading = box.querySelector('h1');
    expect(heading?.getAttribute('id') ?? 'readme-').toMatch(/^readme-|^$/);
    expect(box.querySelector('[id="reader-app"]')).toBeNull();
    expect(box.querySelector('[name]')).toBeNull();
    const jump = box.querySelector('a') as HTMLAnchorElement;
    expect(jump.getAttribute('href')).toBe('#readme-reader-app');
  });

  it('renders ordinary Markdown structure', () => {
    const box = render('# Title\n\nSome *emphasis* and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nblock\n```');
    expect(box.querySelector('h1')?.textContent).toBe('Title');
    expect(box.querySelector('em')?.textContent).toBe('emphasis');
    expect(box.querySelector('table')).not.toBeNull();
    expect(box.querySelector('pre code')?.textContent).toBe('block\n');
  });
});

describe('link resolution', () => {
  it('resolves relative to the containing file', () => {
    expect(resolveBundleLink('intro.md', 'files/notes/x.md', PATHS)).toEqual({
      kind: 'bundle',
      path: 'files/notes/intro.md',
      fragment: '',
    });
    expect(resolveBundleLink('../data.csv', 'files/notes/x.md', PATHS)).toEqual({ kind: 'bundle', path: 'files/data.csv', fragment: '' });
    expect(resolveBundleLink('/files/data.csv', 'files/notes/x.md', PATHS)).toEqual({
      kind: 'bundle',
      path: 'files/data.csv',
      fragment: '',
    });
    expect(resolveBundleLink('../../../files/data.csv', 'files/notes/x.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('//evil.example/x', 'README.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('files/data.csv?x=1', 'README.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('files\\data.csv', 'README.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('files/%ZZ', 'README.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('https://u:p@example.org/', 'README.md', PATHS).kind).toBe('unresolved');
    expect(resolveBundleLink('#sec', 'README.md', PATHS)).toEqual({ kind: 'fragment', fragment: 'sec' });
  });
});

describe('images', () => {
  it('sniffs PNG and JPEG signatures and enforces pixel limits', () => {
    expect(sniffImage(PNG_1X1)).toBe('image/png');
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImage(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
    expect(imageDimensions(PNG_1X1)).toEqual({ width: 1, height: 1 });
    expect(renderableImage(PNG_1X1)).toBe('image/png');
    const huge = PNG_1X1.slice();
    new DataView(huge.buffer).setUint32(16, 100000);
    new DataView(huge.buffer).setUint32(20, 100000);
    expect(renderableImage(huge)).toBeNull();
    // Minimal JPEG header with SOF0 640x480.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(imageDimensions(jpeg)).toEqual({ width: 640, height: 480 });
  });
});

// jsdom does not fetch stylesheets, so signal that the math stylesheet is ready.
async function finishTypesetting(): Promise<void> {
  document.querySelector('link[href="/assets/katex/katex.min.css"]')?.dispatchEvent(new Event('load'));
  await vi.dynamicImportSettled();
}

describe('signed math notation', () => {
  it('treats metadata as plain text with inline expressions only', async () => {
    const title = document.createElement('h1');
    inlineMetadata(title, '**Literal** <i>title</i> $x^2$; $$a + $b$ + c$$.');
    await finishTypesetting();
    expect(title.querySelectorAll('math')).toHaveLength(1);
    expect(title.querySelector('i, strong')).toBeNull();
    expect(title.textContent).toContain('$$a + $b$ + c$$');
    expect(title.textContent).toContain('**Literal** <i>title</i>');
  });
  it('keeps TeX intact through Markdown parsing and emits accessible MathML', async () => {
    const box = render('Energy $E_i^2$.\n\n$$\n\\begin{aligned}a &= b \\\\ c &= d\\end{aligned}\n$$');
    await finishTypesetting();
    expect(box.querySelector('.sci-math msup, .sci-math msubsup')).not.toBeNull();
    expect(box.querySelector('.sci-display math[display="block"] mtable')).not.toBeNull();
    expect(box.querySelector('annotation')?.textContent).toBe('E_i^2');
  });
  it('keeps prices, code and unmatched delimiters literal', async () => {
    const box = render('Pay $5 or $12. Literal \\$x\\$. `$code$`\n\n```text\n$$\nx\n$$\n```\n\nUnclosed $y');
    await finishTypesetting();
    expect(box.querySelector('math')).toBeNull();
    expect(box.querySelector('pre')?.textContent).toContain('$$\nx\n$$');
    expect(box.textContent).toContain('Pay $5 or $12. Literal $x$.');
  });
  it('renders ordinal suffixes, TeX alphabets and permissive display notation', async () => {
    const box = render('The $n$th term belongs to $\\mathbb{R}$.\n\n$$\na \\\\ b\n$$');
    await finishTypesetting();
    expect(box.querySelectorAll('.katex-html')).toHaveLength(3);
    expect(box.querySelector('.sci-math')?.nextSibling?.textContent).toContain('th term');
    expect(box.querySelector('.sci-display math')).not.toBeNull();
  });
  it('retains an unknown expression and gives math no authority to load images', async () => {
    const box = render('$\\undefinedSci{x}$ and $\\includegraphics{https://example.org/image.png}$');
    await finishTypesetting();
    expect(box.textContent).toContain('$\\undefinedSci{x}$');
    expect(box.querySelector('img, a, svg, iframe')).toBeNull();
  });
});
