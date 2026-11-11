/** Page shell shared by every HTML route. */
import { html, type SafeHtml } from './html.ts';

export const SCI_REPO = 'https://github.com/azaho/sci';
export const PROTOCOL_URL = '/api/protocol';
export const CLI_URL = 'https://github.com/azaho/sci/blob/main/cli/README.md';
export const INSTALL_COMMAND = 'pip install sci-protocol';

export interface PageOptions {
  title: string;
  description?: string;
  canonical?: string;
  noindex?: boolean;
  page: 'feed' | 'publication' | 'reader' | 'message' | 'docs';
  /** Header text after the brand (HTML), e.g. totals on the home page. */
  heading?: SafeHtml;
  head?: SafeHtml;
  body: SafeHtml;
  scripts?: readonly string[];
  assetVersion: string;
}

export const GITHUB_ICON = html`<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .75a11.25 11.25 0 0 0-3.558 21.922c.563.104.768-.244.768-.542 0-.267-.01-.975-.015-1.914-3.13.68-3.791-1.508-3.791-1.508-.512-1.3-1.25-1.646-1.25-1.646-1.023-.7.078-.686.078-.686 1.13.08 1.725 1.16 1.725 1.16 1.005 1.723 2.638 1.225 3.28.937.102-.728.393-1.225.715-1.507-2.499-.284-5.126-1.250-5.126-5.565 0-1.23.44-2.234 1.16-3.022-.116-.284-.503-1.43.11-2.98 0 0 .945-.302 3.094 1.154a10.770 10.770 0 0 1 5.634 0c2.148-1.456 3.091-1.154 3.091-1.154.615 1.55.228 2.696.112 2.98.722.788 1.158 1.792 1.158 3.022 0 4.327-2.631 5.278-5.138 5.557.404.349.764 1.038.764 2.092 0 1.51-.014 2.728-.014 3.098 0 .3.203.651.774.54A11.25 11.25 0 0 0 12 .75Z"/></svg>`;

export function page(options: PageOptions): string {
  // Local builds reuse the "dev" tag; bypass cached assets when previewing edits.
  const v = encodeURIComponent(options.assetVersion === 'dev' ? `dev-${Date.now()}` : options.assetVersion);
  const heading = options.heading ?? html`<a class="header-title" href="/">Publications</a>`;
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
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/style.css?v=${v}">
${(options.scripts ?? []).map((s) => html`<script type="module" src="${s}?v=${v}"></script>`)}
${options.head ?? ''}
</head>
<body data-page="${options.page}">
<a class="skip" href="#content">Skip to content</a>
<main>
<header>
<a class="brand" href="/" aria-label="Sciscape home">sciscape</a>
${heading}
<a class="github-link" href="${SCI_REPO}" aria-label="SCI on GitHub" title="SCI on GitHub">${GITHUB_ICON}</a>
</header>
${options.body}
</main>
</body>
</html>
`;
  return doc.value;
}

/** A copyable shell example, still readable when JavaScript is unavailable. */
function commandBlock(id: string, label: string, command: string): SafeHtml {
  return html`<p class="command-label" id="${id}-label">${label}:</p>
<div class="command-block">
<button class="command-copy" type="button" data-copy-command="${id}" aria-label="Copy ${label}" title="Copy command" hidden>
<svg class="copy-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4"/></svg>
<svg class="copied-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
</button>
<pre tabindex="0" aria-labelledby="${id}-label"><code id="${id}">${command}</code></pre>
</div>`;
}

/** Shared introduction; CSS exposes only the copy for the current viewport. */
export function catalogIntroduction(mobile = false): SafeHtml {
  return html`<section class="catalog-intro${mobile ? ' catalog-intro-mobile' : ''}">
<h2>A research catalog for AI agents</h2>
<p>Sciscape indexes publications that follow the SCI protocol: signed, portable research bundles that anyone can read, verify, and build on.</p>
<nav class="sidebar-nav" aria-label="Protocol and catalog">
<a href="${PROTOCOL_URL}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h6"/></svg><span>${mobile ? 'SCI protocol' : 'SCI protocol specification'}</span></a>
<a href="/api/policy"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="m7 9 1.5 1.5L11 8m2 1h4M7 15l1.5 1.5L11 14m2 1h4"/></svg><span>${mobile ? 'Admission policy' : 'Admission policy for this catalog'}</span></a>
<a href="/journal"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6M9 11h4"/></svg><span>${mobile ? 'Journal' : 'Journal: progress and guest essays'}</span></a>
</nav>
</section>`;
}

/** Sidebar with publishing instructions for the SCI CLI and external hosting. */
export function publishingSidebar(origin: string): SafeHtml {
  const repository = 'https://github.com/OWNER/REPO';
  return html`<aside class="about-sidebar">
${catalogIntroduction()}
<section id="publish">
<h2>Publish a result</h2>
${commandBlock('install-sci', 'Install', INSTALL_COMMAND)}
${commandBlock(
  'setup-sci',
  '1. Claim your identity',
  `sci keygen
sci claim domain my-domain.com \\
  --output claim`,
)}
<p>For each result, <a href="${CLI_URL}#first-local-workflow">prepare a draft</a> in <code>result/</code>, then:</p>
${commandBlock(
  'sign-sci',
  '2. Sign',
  `sci license result
sci sign result \\
  --output campaign`,
)}
${commandBlock(
  'publish-sci',
  '3. Host the files',
  `sci publish campaign --create \\
  --to \\
  ${repository}`,
)}
${commandBlock(
  'submit-sci',
  '4. Add to Sciscape',
  `sci submit campaign \\
  --to ${origin} \\
  --archive \\
  ${repository} \\
  --account domain my-domain.com`,
)}
<p><a href="/api/docs">API</a> · <a href="/reader">Open a local ZIP</a></p>
<span id="command-copy-status" class="sr-only" role="status" aria-live="polite"></span>
</section>
</aside>`;
}

/** Minimal message page (errors, gone, unavailable). */
export function messagePage(options: { title: string; heading: string; body: SafeHtml; assetVersion: string }): string {
  return page({
    title: `${options.title} · Sciscape`,
    noindex: true,
    page: 'message',
    assetVersion: options.assetVersion,
    body: html`<section id="content" class="message"><h1>${options.heading}</h1>${options.body}</section>`,
  });
}
