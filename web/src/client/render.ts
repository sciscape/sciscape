/**
 * README rendering and bundle link resolution for verified publication text.
 *
 * Markdown is rendered by markdown-it with raw HTML and images disabled, then sanitized by
 * DOMPurify into a DOM fragment. Links are rewritten from the sanitized DOM only:
 * - bundle-relative links resolve against the README location and must name a verified
 *   manifest path; they become in-page actions that use verified bytes,
 * - absolute http(s)/mailto links stay links (never auto-loaded),
 * - anything else becomes plain text.
 * No unlisted external resource is loaded automatically.
 */
import { enableMath } from './markdown-math.ts';
import { typeset } from './math.ts';
import DOMPurify from './vendor/dompurify-3.4.17.mjs';
import markdownit from './vendor/markdown-it-15.0.3.mjs';

export type LinkTarget =
  | { kind: 'bundle'; path: string; fragment: string }
  | { kind: 'fragment'; fragment: string }
  | { kind: 'external'; href: string }
  | { kind: 'unresolved'; reason: string };

/**
 * Resolve a link from a bundle text file. `base` is the bundle path of the file containing the
 * link (e.g. `README.md` or `files/notes/intro.md`). Bundle paths never contain `.`/`..` segments
 * (SCI protocol §3.1), so dot segments are resolved here and must not climb above the root.
 */
export function resolveBundleLink(href: string, base: string, paths: ReadonlySet<string>): LinkTarget {
  const value = href.trim();
  if (value === '') return { kind: 'unresolved', reason: 'empty' };
  if (value.startsWith('#')) return { kind: 'fragment', fragment: value.slice(1) };
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value);
  if (scheme) {
    const name = scheme[1]?.toLowerCase();
    if (name === 'http' || name === 'https' || name === 'mailto') {
      try {
        const url = new URL(value);
        if (url.username || url.password) return { kind: 'unresolved', reason: 'credentials' };
        return { kind: 'external', href: url.href };
      } catch {
        return { kind: 'unresolved', reason: 'invalid URL' };
      }
    }
    return { kind: 'unresolved', reason: 'scheme' };
  }
  if (value.startsWith('//') || value.startsWith('\\')) return { kind: 'unresolved', reason: 'network-path reference' };
  if (value.includes('\\')) return { kind: 'unresolved', reason: 'backslash' };
  const hashIndex = value.indexOf('#');
  const beforeHash = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  const fragment = hashIndex >= 0 ? value.slice(hashIndex + 1) : '';
  const queryIndex = beforeHash.indexOf('?');
  if (queryIndex >= 0) return { kind: 'unresolved', reason: 'query string' };
  let decoded: string;
  try {
    decoded = decodeURIComponent(beforeHash);
  } catch {
    return { kind: 'unresolved', reason: 'invalid escape' };
  }
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return { kind: 'unresolved', reason: 'control character' };
  const segments = decoded.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const part of decoded.replace(/^\/+/, '').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return { kind: 'unresolved', reason: 'outside bundle' };
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  const path = segments.join('/');
  if (path === '' || !paths.has(path)) return { kind: 'unresolved', reason: 'not in signed manifest' };
  return { kind: 'bundle', path, fragment };
}

const PURIFY_CONFIG = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'img',
    'picture',
    'source',
    'video',
    'audio',
    'track',
    'iframe',
    'object',
    'embed',
    'style',
    'link',
    'meta',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'svg',
    'math',
  ],
  FORBID_ATTR: ['style', 'srcset', 'src', 'background', 'poster', 'formaction', 'xlink:href', 'action', 'ping'],
  ALLOW_DATA_ATTR: false,
  // Absolute http(s)/mailto, in-page fragments, or scheme-less relative references.
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|[^:]*$|[^:/?#]*[/?#])/i,
  RETURN_DOM_FRAGMENT: true as const,
};

let renderer: ReturnType<typeof markdownit> | null = null;

function markdown(): ReturnType<typeof markdownit> {
  if (!renderer) {
    renderer = markdownit({ html: false, linkify: false, typographer: false });
    renderer.disable(['image']);
    enableMath(renderer);
  }
  return renderer;
}

export interface RenderOptions {
  /** Bundle path of the rendered file. */
  base: string;
  /** Verified manifest paths. */
  paths: ReadonlySet<string>;
  /** Open a verified bundle file (download or view). */
  onOpenPath?: (path: string, anchor: HTMLAnchorElement) => void;
  /** Prefix for heading ids, so fragment links stay inside this document. */
  idPrefix?: string;
}

/** Render sanitized Markdown into `container` (its previous content is replaced). */
export function renderMarkdown(container: HTMLElement, source: string, options: RenderOptions): void {
  const doc = container.ownerDocument;
  if (!DOMPurify.isSupported) {
    renderPlainText(container, source);
    return;
  }
  const fragment = DOMPurify.sanitize(markdown().render(source), PURIFY_CONFIG);
  rewriteLinks(fragment, doc, options);
  for (const node of fragment.querySelectorAll<HTMLElement>('.sci-math, .sci-display')) {
    void typeset(node, node.textContent ?? '', node.classList.contains('sci-display'));
  }
  container.replaceChildren(fragment);
  container.classList.add('markdown');
  container.classList.remove('plain');
}

export function renderPlainText(container: HTMLElement, text: string): void {
  container.textContent = text;
  container.classList.add('plain');
  container.classList.remove('markdown');
}

function rewriteLinks(fragment: DocumentFragment, doc: Document, options: RenderOptions): void {
  for (const element of Array.from(fragment.querySelectorAll('[id], [name]'))) {
    // Prefix ids so publisher content cannot clobber page elements.
    const id = element.getAttribute('id');
    if (id !== null) element.setAttribute('id', `${options.idPrefix ?? 'readme-'}${id}`);
    element.removeAttribute('name');
  }
  for (const anchor of Array.from(fragment.querySelectorAll('a'))) {
    const href = anchor.getAttribute('href');
    const text = anchor.textContent ?? '';
    const target =
      href === null ? ({ kind: 'unresolved', reason: 'no href' } as const) : resolveBundleLink(href, options.base, options.paths);
    if (target.kind === 'external') {
      anchor.setAttribute('href', target.href);
      anchor.setAttribute('rel', 'nofollow ugc noopener noreferrer');
      anchor.setAttribute('referrerpolicy', 'no-referrer');
      anchor.removeAttribute('target');
      anchor.classList.add('external');
    } else if (target.kind === 'fragment') {
      anchor.setAttribute('href', `#${options.idPrefix ?? 'readme-'}${target.fragment}`);
    } else if (target.kind === 'bundle') {
      anchor.setAttribute('href', '#');
      anchor.setAttribute('data-sci-path', target.path);
      anchor.setAttribute('title', `Signed file: ${target.path}`);
      anchor.classList.add('bundle-link');
      const onOpen = options.onOpenPath;
      if (onOpen) {
        anchor.addEventListener('click', (event) => {
          event.preventDefault();
          onOpen(target.path, anchor);
        });
      }
    } else {
      const span = doc.createElement('span');
      span.className = 'unresolved-link';
      span.title = `Link not followed (${target.reason})`;
      span.textContent = text;
      anchor.replaceWith(span);
    }
  }
}
