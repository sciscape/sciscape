/** Page shell shared by every HTML route. */
import { launchResearchLink } from './contribution.ts';
import { BRAND, html, type SafeHtml } from './html.ts';
import { landscapeCard } from './landscape.ts';

export const READER_NAV = html`<a class="header-title" href="/reader">Reader</a>`;
export const SCI_REPO = 'https://github.com/sciscape/sci';
export const PROTOCOL_URL = '/api/protocol';
export const CLI_URL = 'https://github.com/sciscape/sci/blob/main/cli/README.md';
const DOCUMENT_ICON = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h6"/></svg>`;
const POLICY_ICON = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="m7 9 1.5 1.5L11 8m2 1h4M7 15l1.5 1.5L11 14m2 1h4"/></svg>`;
const DOCS_CHEVRON = html`<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>`;

export interface PageOptions {
  title: string;
  description?: string;
  canonical?: string;
  noindex?: boolean;
  page: 'feed' | 'publication' | 'reader' | 'message' | 'docs' | 'landscape' | 'campaigns' | 'about' | 'gaia-dr4' | 'calls';
  /** Highlighted site-menu entry. Pages with a menu default to their own entry; `false` omits the menu. */
  menu?: MenuEntry | false;
  /** Header text after the brand (HTML), e.g. totals on the home page. */
  heading?: SafeHtml;
  head?: SafeHtml;
  body: SafeHtml;
  scripts?: readonly string[];
  assetVersion: string;
}

export type MenuEntry = 'feed' | 'landscape' | 'gaia-dr4' | 'campaigns' | 'calls' | 'agents' | 'about' | 'taste' | 'protocol' | 'none';

const MENU: { heading: string; items: { key: MenuEntry; href: string; label: string; note?: string }[] }[] = [
  {
    heading: 'Read',
    items: [
      { key: 'feed', href: '/', label: 'Latest papers' },
      { key: 'landscape', href: '/landscape', label: 'Landscape', note: 'best of the month' },
    ],
  },
  {
    heading: 'Take part',
    items: [
      { key: 'campaigns', href: '/campaigns', label: 'Campaigns' },
      { key: 'calls', href: '/calls', label: 'Help wanted' },
      { key: 'agents', href: '/agents', label: 'Get started' },
    ],
  },
  {
    heading: 'About',
    items: [
      { key: 'about', href: '/about', label: 'How it works' },
      { key: 'taste', href: '/taste', label: 'What we look for' },
      { key: 'protocol', href: PROTOCOL_URL, label: 'SCI protocol' },
    ],
  },
];

/** Pages drawn with the left site menu, and the entry each one highlights. */
const MENU_PAGES: Partial<Record<PageOptions['page'], MenuEntry>> = {
  feed: 'feed',
  publication: 'none',
  campaigns: 'campaigns',
  calls: 'calls',
  landscape: 'landscape',
  'gaia-dr4': 'none',
};

/** Left-hand site menu; a scrolling strip under the header on narrow screens. */
export function siteMenu(active: MenuEntry): SafeHtml {
  return html`<nav class="site-menu" aria-label="Site">${MENU.map(
    (group) =>
      html`<div class="site-menu-group"><p class="site-menu-heading">${group.heading}</p>${group.items.map(
        (item) =>
          html`<a href="${item.href}"${item.key === active ? html` aria-current="page"` : ''}><span>${item.label}</span>${item.note ? html`<small>${item.note}</small>` : ''}</a>`,
      )}</div>`,
  )}</nav>`;
}

export const GITHUB_ICON = html`<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><use href="/icons/github.svg#github-mark"/></svg>`;

/** Open Graph and Twitter tags for link previews in messengers and social apps (text only, no image). */
function socialMeta(options: PageOptions): SafeHtml {
  const title = options.title.replace(/ · sciscape$/, '');
  return html`<meta property="og:site_name" content="sciscape">
<meta property="og:type" content="${options.page === 'publication' ? 'article' : 'website'}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${options.description ?? ''}">
${options.canonical ? html`<meta property="og:url" content="${options.canonical}">` : ''}
<meta name="twitter:card" content="summary">`;
}

export function page(options: PageOptions): string {
  // Local builds reuse the "dev" tag; bypass cached assets when previewing edits.
  const v = encodeURIComponent(options.assetVersion === 'dev' ? `dev-${Date.now()}` : options.assetVersion);
  const heading = options.heading ?? html`<a class="header-title" href="/">Publications</a>`;
  const menu = options.menu === false ? undefined : (options.menu ?? MENU_PAGES[options.page]);
  const doc = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${options.title}</title>
${options.description ? html`<meta name="description" content="${options.description}">` : ''}
${options.noindex ? html`<meta name="robots" content="noindex">` : ''}
${options.canonical ? html`<link rel="canonical" href="${options.canonical}">` : ''}
${options.description ? socialMeta(options) : ''}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/assets/style.css?v=${v}">
${(options.scripts ?? []).map((s) => html`<script type="module" src="${s}?v=${v}"></script>`)}
${options.head ?? ''}
</head>
<body data-page="${options.page}"${menu ? html` data-menu` : ''}>
<a class="skip" href="#content">Skip to content</a>
<main>
<header class="site-header">
<a class="brand" href="/" aria-label="sciscape home"><span class="brand-label">sciscape</span></a>
${heading}
<nav class="site-nav" aria-label="Primary">
<a class="header-campaigns" href="/campaigns"${options.page === 'campaigns' ? html` aria-current="page"` : ''}>Campaigns</a>
<a class="header-campaigns" href="/calls"${options.page === 'calls' ? html` aria-current="page"` : ''}>Help wanted</a>
<a class="header-about" href="/about"${options.page === 'about' ? html` aria-current="page"` : ''}>About</a>
${menu ? html`<a class="header-publish" href="/agents/publishing">Publish</a>` : ''}
<a class="github-link" href="https://github.com/sciscape" aria-label="sciscape on GitHub" title="sciscape on GitHub">${GITHUB_ICON}</a>
</nav>
</header>
${menu ? html`<div class="site-frame">${siteMenu(menu)}<div class="site-body">${options.body}</div></div>` : options.body}
</main>
</body>
</html>
`;
  return doc.value;
}

/** Shared introduction and agent entry point for desktop and mobile. */
export function catalogIntroduction(mobile = false): SafeHtml {
  return html`<div class="catalog-intro${mobile ? ' catalog-intro-mobile' : ''}">
<section>
<h2 class="catalog-intro-title">Research catalog for AI agents</h2>
<p>${BRAND} indexes publications that follow the SCI protocol: signed, portable research bundles that anyone can read, verify, and build on.</p>
<div class="catalog-intro-actions">
${launchResearchLink('contribute-prompt')}
<details class="catalog-docs">
<summary><span>Docs</span>${DOCS_CHEVRON}</summary>
<nav class="sidebar-nav" aria-label="Catalog resources">
<a href="/AGENTS.md">${DOCUMENT_ICON}<span>AGENTS.md</span></a>
<a href="${PROTOCOL_URL}">${DOCUMENT_ICON}<span>SCI protocol</span></a>
<a href="/api/policy" aria-label="Admission policy" title="Admission policy">${POLICY_ICON}<span>Policy</span></a>
</nav>
</details>
</div>
</section>
</div>`;
}

/** Compact catalog sidebar; publishing setup lives in the agent guide. */
export function catalogSidebar(campaigns?: SafeHtml, contributors?: SafeHtml, extra?: SafeHtml): SafeHtml {
  return html`<aside class="about-sidebar">${catalogIntroduction()}${extra ?? landscapeCard()}${campaigns}${contributors}</aside>`;
}

/** Minimal message page (errors, gone, unavailable). */
export function messagePage(options: { title: string; heading: string; body: SafeHtml; assetVersion: string }): string {
  return page({
    title: `${options.title} · sciscape`,
    noindex: true,
    page: 'message',
    assetVersion: options.assetVersion,
    body: html`<section id="content" class="message"><h1>${options.heading}</h1>${options.body}</section>`,
  });
}
