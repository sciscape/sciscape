// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abstractExcerpt, enhanceAbstract, loadPreview, startHome } from '../../src/client/home.ts';
import { renderRow } from '../../src/html/publication-row.ts';
import { catalogRow, ID_A, ORIGIN } from '../helpers.ts';
import { DESCRIPTOR, makeBundle, mockNet, PNG_1X1 } from './bundle.ts';

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function row(id: string, path: string, descriptors: string[]): HTMLElement {
  document.body.innerHTML = `<article class="pub"><div class="pub-body with-figure"><div class="pub-text"><p class="summary"><span class="abstract-text"></span></p></div><div class="pub-thumbnail" aria-busy="true"></div></div></article>`;
  const t = document.querySelector('.pub-thumbnail') as HTMLElement;
  t.dataset.sciId = id;
  t.dataset.sciPath = path;
  t.dataset.sciDescriptors = JSON.stringify(descriptors);
  t.dataset.sciAlt = 'Figure';
  return t;
}

describe('catalog topics', () => {
  it('keeps keywords and subjects in one topic line with working filter links', () => {
    document.body.innerHTML = renderRow(
      catalogRow(ID_A, {
        keywords: ['Metasurface', 'fMRI', 'metasurface'],
        categories: [{ scheme: 'arxiv', code: 'physics.optics' }],
      }),
      'latest',
      ORIGIN,
    ).value;
    const topics = document.querySelector('.publication-topics');
    expect(topics?.textContent).toBe('Metasurface · fMRI · Optics');
    expect(document.querySelector('.pub-text')?.children).toHaveLength(2);
    const links = [...(topics?.querySelectorAll('a') ?? [])];
    expect(links).toHaveLength(3);
    expect(new URL(links[1]?.getAttribute('href') ?? '', ORIGIN).searchParams.getAll('tag')).toEqual(['fmri']);
    expect(new URL(links[0]?.getAttribute('href') ?? '', ORIGIN).searchParams.getAll('tag')).toEqual(['metasurface']);
    expect(new URL(links[2]?.getAttribute('href') ?? '', ORIGIN).searchParams.get('code')).toBe('physics.optics');
    // Publication discovery stays crawlable; filter combinations must not expand the crawl graph.
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="/?"]')) {
      expect(link.relList.contains('nofollow')).toBe(true);
    }
    expect(document.querySelector<HTMLAnchorElement>('a.title')?.relList.contains('nofollow')).toBe(false);
  });

  it('expands keywords after the first three distinct tags and keeps the field visible', () => {
    const row = catalogRow(ID_A, {
      keywords: ['Light', 'light', 'phase', 'wave', 'beam', 'laser'],
      categories: [{ scheme: 'arxiv', code: 'physics.optics' }],
    });
    document.body.innerHTML = renderRow(row, 'latest', ORIGIN).value;
    const topics = document.querySelector('.publication-topics');
    const disclosure = topics?.querySelector('details');
    const toggle = disclosure?.querySelector('summary');
    if (!topics || !disclosure || !toggle) throw new Error('Missing keyword disclosure');
    expect([...topics.querySelectorAll('.keywords > a')].map((a) => a.textContent)).toEqual(['Light', 'phase', 'wave']);
    expect(disclosure.open).toBe(false);
    toggle.click();
    expect(disclosure.open).toBe(true);
    expect([...disclosure.querySelectorAll('a')].map((a) => new URL(a.href).searchParams.get('tag'))).toEqual(['beam', 'laser']);
    toggle.click();
    expect(disclosure.open).toBe(false);
    expect(topics.lastElementChild?.textContent).toBe('Optics');
  });

  it.each([
    { keywords: ['one', 'two', 'three'], categories: [], text: 'one · two · three' },
    { keywords: [], categories: [{ scheme: 'arxiv', code: 'physics.optics' }], text: 'Optics' },
    { keywords: ['metasurface'], categories: [], text: 'metasurface' },
    { keywords: [], categories: [], text: undefined },
  ])('omits unnecessary separators for $text', ({ keywords, categories, text }) => {
    document.body.innerHTML = renderRow(catalogRow(ID_A, { keywords, categories }), 'latest', ORIGIN).value;
    expect(document.querySelector('.publication-topics')?.textContent).toBe(text);
    expect(document.querySelector('.topic-separator')).toBeNull();
  });
});

describe('home page script', () => {
  it('finds an exact contributor handle when submitted as plain text', () => {
    document.body.innerHTML = `<section class="contributors"><a class="contributor-name" href="/?account=github%3Arykaufman">Ryan</a></section><form id="filters"><input id="search" name="q"><div id="search-suggestions" hidden></div><button type="submit">Search</button></form>`;
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    startHome();
    const input = document.querySelector<HTMLInputElement>('#search');
    if (!input) throw new Error('Missing search');
    input.value = 'rykaufman';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelector('.suggestion small')?.textContent).toBe('GitHub');
    document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    expect(assign).toHaveBeenCalledWith('/?account=github%3Arykaufman');
  });

  it('applies an explicit sort and time range together with a newly typed query', () => {
    document.body.innerHTML = `<form id="filters"><input id="search" name="q"><details class="catalog-options" open><summary>Options</summary><input type="radio" name="sort" value="cited" checked><input type="radio" name="range" value="7d" checked><button class="catalog-options-apply" type="submit">Apply</button></details></form>`;
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    startHome();
    const input = document.querySelector<HTMLInputElement>('#search');
    const apply = document.querySelector<HTMLButtonElement>('.catalog-options-apply');
    if (!input || !apply) throw new Error('Missing search controls');
    input.value = 'neural';
    apply.click();
    const params = new URL(assign.mock.calls[0]?.[0], 'https://sciscape.io').searchParams;
    expect(Object.fromEntries(params)).toEqual({ q: 'neural', sort: 'cited', range: '7d' });
  });

  it('renders complete equations in excerpts, expanded abstracts and catalog titles', async () => {
    const abstract = 'word '.repeat(58) + '$a + b + c$ ' + 'tail '.repeat(45);
    document.body.innerHTML = renderRow(catalogRow(ID_A, { title: 'A bound on $a$', abstract }), 'latest', ORIGIN).value;
    startHome();
    startHome();
    const title = document.querySelector('.pub .title');
    document.querySelector('link[href="/assets/katex/katex.min.css"]')?.dispatchEvent(new Event('load'));
    await vi.waitFor(() => expect(title?.querySelectorAll('math')).toHaveLength(1));
    const summary = document.querySelector('.summary');
    expect(summary?.querySelector('annotation')?.textContent).toBe('a + b + c');
    const toggle = summary?.querySelector('button');
    toggle?.click();
    expect(summary?.textContent).toContain('tail tail');
    toggle?.click();
    expect(summary?.textContent).not.toContain('tail');
    await vi.waitFor(() => expect(summary?.querySelectorAll('math')).toHaveLength(1));
  });
  it('excerpts long abstracts and toggles the full text', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    expect(abstractExcerpt('short text')).toBe('short text');
    const ex = abstractExcerpt(long);
    expect(ex.length).toBeLessThan(long.length);
    expect(ex.endsWith('.')).toBe(true);
    document.body.innerHTML = `<p class="summary"><span class="abstract-text"></span></p>`;
    const p = document.querySelector('.summary') as HTMLElement;
    (p.querySelector('.abstract-text') as HTMLElement).textContent = long;
    enhanceAbstract(p);
    const toggle = p.querySelector('button') as HTMLButtonElement;
    expect(p.textContent).not.toContain('Sentence number 29');
    toggle.click();
    expect(p.textContent).toContain('Sentence number 29');
  });

  it.each([1, 1.5, 2, 3])('loads the original verified figure with a width cap at %sx density', async (density) => {
    vi.stubGlobal('devicePixelRatio', density);
    const bundle = makeBundle({
      readme: 'x',
      sci: { title: 't', abstract: 'a', display: [{ path: 'files/fig.png' }] },
      files: { 'files/fig.png': PNG_1X1 },
    });
    const net = mockNet(bundle);
    const t = row(bundle.id, 'files/fig.png', [DESCRIPTOR]);
    await loadPreview(t, net.fetch);
    expect(t.querySelector('img')?.getAttribute('src')).toBe('blob:preview');
    const img = t.querySelector('img') as HTMLImageElement;
    expect(img.style.getPropertyValue('--figure-width')).toBe(`${1 / Math.min(2, density)}px`);
    Object.defineProperty(img, 'naturalWidth', { value: 2 });
    img.dispatchEvent(new Event('load'));
    expect(img.style.getPropertyValue('--figure-width')).toBe(`${2 / Math.min(2, density)}px`);
    vi.stubGlobal('devicePixelRatio', density * 2);
    window.dispatchEvent(new Event('resize'));
    expect(img.style.getPropertyValue('--figure-width')).toBe(`${2 / Math.min(2, density)}px`);
    expect(net.calls.some((c) => c.url.endsWith('/files/fig.png'))).toBe(true);
  });

  it('preview failures keep the publication row', async () => {
    const bundle = makeBundle({
      readme: 'x',
      sci: { title: 't', abstract: 'a' },
      files: { 'files/fig.png': new TextEncoder().encode('not a png') },
    });
    const net = mockNet(bundle);
    const t = row(bundle.id, 'files/fig.png', [DESCRIPTOR]);
    await loadPreview(t, net.fetch);
    expect(document.querySelector('article.pub')).not.toBeNull();
    expect(t.textContent).toBe('Figure not shown');
    const unreachable = row(bundle.id, 'files/fig.png', ['https://down.example/sci/archive.json']);
    await loadPreview(unreachable, net.fetch);
    expect(unreachable.textContent).toBe('Figure unavailable');
    expect(unreachable.getAttribute('aria-busy')).toBe('false');
    const tampered = row(bundle.id, 'files/fig.png', ['http://insecure.example/archive.json']);
    await loadPreview(tampered, net.fetch);
    expect(tampered.textContent).toBe('Figure unavailable');
    expect(document.querySelector('article.pub')).not.toBeNull();
  });
});
