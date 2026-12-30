/**
 * Catalog page enhancements: abstract excerpts, verified image previews, filter auto-submit,
 * and in-place "Load more" (the link itself stays a crawlable next-page URL).
 */
import { openPublication } from '@sci/core';
import { defaultSort, parseHomeQuery } from '../cursor.ts';
import { parseAccountSearch } from '../shared/affiliations.ts';
import { checkArchiveUrl, DIGEST_RE } from '../shared/ids.ts';
import { wireCopyLinks } from './copy-link.ts';
import { renderableImage, sizeFigure } from './images.ts';
import { inlineMathEnd, inlineMetadata } from './math.ts';
import { readerFetch } from './model.ts';
import { wireReportButtons } from './reports.ts';
import { contributorAccount, searchParams, wireSearch } from './search.ts';
import { localizeTimes } from './time.ts';

const MAX_CONCURRENT_PREVIEWS = 3;

/** Excerpt of about 60 words ending at a sentence boundary when possible. */
export function abstractExcerpt(text: string): string {
  const words = text.split(' ');
  if (words.length <= 60) return text;
  let best: { end: number; distance: number } | null = null;
  let count = 0;
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    for (const { segment, index } of new Segmenter('en', { granularity: 'sentence' }).segment(text)) {
      const sentence = segment.trim();
      count += sentence.split(/\s+/).length;
      if (count > 80) break;
      if (count >= 40 && /[.!?]["'”’)\]]*$/.test(sentence) && (!best || Math.abs(count - 60) < best.distance)) {
        best = { end: index + segment.trimEnd().length, distance: Math.abs(count - 60) };
      }
    }
  }
  return best
    ? text.slice(0, best.end)
    : words
        .slice(0, 60)
        .join(' ')
        .replace(/[.,;:!?…–—-]+$/, '');
}

export function enhanceAbstract(summary: HTMLElement): void {
  const span = summary.querySelector<HTMLElement>('.abstract-text');
  if (!span || summary.dataset.enhanced) return;
  summary.dataset.enhanced = '1';
  const full = span.textContent ?? '';
  let excerpt = abstractExcerpt(full);
  // If the excerpt cuts through an equation, include the complete expression.
  if (excerpt !== full && excerpt.includes('$')) {
    for (let i = 0; i < excerpt.length; i++) {
      const end = inlineMathEnd(full, i, full.length);
      if (end > excerpt.length) excerpt = full.slice(0, end);
      if (end > i) i = end - 1;
    }
  }
  inlineMetadata(span, excerpt);
  if (excerpt === full) return;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'abstract-toggle';
  toggle.textContent = '[…]';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', 'Show full abstract');
  toggle.addEventListener('click', () => {
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    inlineMetadata(span, expanded ? full : excerpt);
    toggle.textContent = expanded ? '[less]' : '[…]';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', expanded ? 'Collapse abstract' : 'Show full abstract');
  });
  summary.append(' ', toggle);
}

let active = 0;
const queue: (() => Promise<void>)[] = [];

function schedule(task: () => Promise<void>): void {
  queue.push(task);
  pump();
}

function pump(): void {
  while (active < MAX_CONCURRENT_PREVIEWS && queue.length) {
    const task = queue.shift();
    if (!task) break;
    active++;
    void task().finally(() => {
      active--;
      pump();
    });
  }
}

function previewFailed(thumbnail: HTMLElement, text: string): void {
  thumbnail.setAttribute('aria-busy', 'false');
  thumbnail.classList.add('failed');
  thumbnail.replaceChildren();
  const note = document.createElement('span');
  note.className = 'small';
  note.textContent = text;
  thumbnail.append(note);
}

/** Load one preview through the reader's retrieval and verification code. Failure keeps the row. */
export async function loadPreview(thumbnail: HTMLElement, fetchFn = readerFetch()): Promise<void> {
  const id = thumbnail.dataset.sciId ?? '';
  const path = thumbnail.dataset.sciPath ?? '';
  let descriptors: string[] = [];
  try {
    const parsed = JSON.parse(thumbnail.dataset.sciDescriptors ?? '[]') as unknown;
    if (Array.isArray(parsed)) descriptors = parsed.filter((d): d is string => typeof d === 'string' && checkArchiveUrl(d) !== null);
  } catch {
    descriptors = [];
  }
  if (!DIGEST_RE.test(id) || !path || !descriptors.length) {
    previewFailed(thumbnail, 'Figure unavailable');
    return;
  }
  try {
    const publication = await openPublication(descriptors, id, { fetch: fetchFn });
    const bytes = await publication.readFile(path);
    const type = renderableImage(bytes);
    if (!type) {
      previewFailed(thumbnail, 'Figure not shown');
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    const img = document.createElement('img');
    sizeFigure(img, bytes);
    img.alt = thumbnail.dataset.sciAlt ?? 'Publication figure';
    img.decoding = 'async';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'figure-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Expand figure');
    toggle.addEventListener('click', () => {
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', expanded ? 'Collapse figure' : 'Expand figure');
      thumbnail.closest('.pub-body')?.classList.toggle('figure-expanded', expanded);
    });
    img.addEventListener('load', () => {
      thumbnail.classList.add('loaded');
      thumbnail.setAttribute('aria-busy', 'false');
    });
    img.addEventListener('error', () => previewFailed(thumbnail, 'Figure not shown'));
    img.src = url;
    thumbnail.replaceChildren(img, toggle);
  } catch {
    previewFailed(thumbnail, 'Figure unavailable');
  }
}

function observePreviews(root: ParentNode): void {
  const thumbnails = Array.from(root.querySelectorAll<HTMLElement>('.pub-thumbnail[data-sci-id]:not([data-observed])'));
  const start = (t: HTMLElement): void => schedule(() => loadPreview(t));
  if (typeof IntersectionObserver === 'undefined') {
    for (const t of thumbnails) start(t);
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          start(entry.target as HTMLElement);
        }
      }
    },
    { rootMargin: '400px' },
  );
  for (const t of thumbnails) {
    t.dataset.observed = '1';
    observer.observe(t);
  }
}

function enhanceRows(root: ParentNode): void {
  localizeTimes(root);
  wireReportButtons(root);
  wireCopyLinks(root);
  for (const summary of Array.from(root.querySelectorAll<HTMLElement>('.pub .summary'))) enhanceAbstract(summary);
  for (const title of root.querySelectorAll<HTMLElement>('.pub .title')) {
    if (!title.dataset.mathEnhanced && title.textContent?.includes('$')) {
      inlineMetadata(title, title.textContent);
      title.dataset.mathEnhanced = '1';
    }
  }
  observePreviews(root);
}

function wireLoadMore(): void {
  const more = document.getElementById('more') as HTMLAnchorElement | null;
  const list = document.getElementById('publications');
  if (!more || !list) return;
  more.addEventListener('click', async (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    more.setAttribute('aria-busy', 'true');
    try {
      const target = new URL(more.href, location.href);
      if (target.origin !== location.origin) throw new Error('cross-origin');
      const response = await fetch(target.href, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      if (!response.ok) throw new Error(String(response.status));
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const rows = Array.from(doc.querySelectorAll('#publications > article.pub'));
      const fragment = document.createDocumentFragment();
      for (const row of rows) fragment.append(document.importNode(row, true));
      list.append(fragment);
      enhanceRows(list);
      const next = doc.getElementById('more') as HTMLAnchorElement | null;
      if (next) more.href = next.getAttribute('href') ?? '';
      else more.remove();
    } catch {
      location.href = more.href;
    } finally {
      more.removeAttribute('aria-busy');
    }
  });
}

function wireFilters(): void {
  const form = document.getElementById('filters') as HTMLFormElement | null;
  if (!form) return;
  wireSearch(form);
  const originalQuery = form.querySelector<HTMLInputElement>('#search')?.value ?? '';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const params = searchParams(form);
    const text = params.get('q') ?? '';
    const knownAccount = contributorAccount(text);
    if (knownAccount) {
      params.delete('q');
      params.set('account', knownAccount);
    }
    if (text !== originalQuery && !parseAccountSearch(text) && !event.submitter?.classList.contains('catalog-options-apply')) {
      params.delete('sort');
      params.delete('range');
    }
    const parsed = parseHomeQuery(params);
    if (parsed.kind === 'ok' && params.get('sort') === defaultSort(parsed.query.filters)) params.delete('sort');
    const suffix = params.toString();
    location.assign(parsed.kind === 'redirect' ? parsed.location : suffix ? `/?${suffix}` : '/');
  });
  const options = form.querySelector<HTMLDetailsElement>('.catalog-options');
  options?.addEventListener('toggle', () => {
    const panel = options.querySelector<HTMLElement>('.catalog-options-panel');
    if (options.open && panel) {
      panel.style.maxHeight = `${Math.max(140, innerHeight - panel.getBoundingClientRect().top - 12)}px`;
    }
  });
  document.addEventListener('click', (event) => {
    if (options?.open && event.target instanceof Node && !options.contains(event.target)) options.open = false;
  });
  options?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      options.open = false;
      options.querySelector('summary')?.focus();
      event.preventDefault();
    }
  });
}

export function startHome(): void {
  enhanceRows(document);
  wireLoadMore();
  wireFilters();
}

if (typeof document !== 'undefined') {
  if (document.body?.dataset.page === 'feed') startHome();
  else {
    for (const publications of document.querySelectorAll('.campaign-workflows, #research-map, .campaign-feed, .campaign-directory')) {
      enhanceRows(publications);
    }
  }
}
