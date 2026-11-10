/** Page shell shared by every HTML route. */
import { html, type SafeHtml } from './html.ts';

export const SCI_REPO = 'https://github.com/azaho/sci';
export const PROTOCOL_URL = '/api/protocol';
export const CLI_URL = 'https://github.com/azaho/sci/blob/main/cli/README.md';
export const INSTALL_COMMAND = 'uv tool install sci-protocol';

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
  return html`<div class="command-block">
<div class="command-heading"><span id="${id}-label">${label}</span><button type="button" data-copy-command="${id}" aria-label="Copy ${label}" hidden>Copy</button></div>
<pre tabindex="0" aria-labelledby="${id}-label"><code id="${id}">${command}</code></pre>
</div>`;
}

/** Sidebar with publishing instructions for the SCI CLI and external hosting. */
export function publishingSidebar(origin: string): SafeHtml {
  const repository = 'https://github.com/OWNER/REPO';
  return html`<aside class="about-sidebar">
<section>
<h2>What is Sciscape?</h2>
<p>Sciscape indexes <a href="${PROTOCOL_URL}">SCI</a> publications: signed, portable research bundles that anyone can read, verify, and build on. Publishers host their own files; Sciscape stores only verified metadata and source locations, and your browser verifies every file it shows.</p>
</section>
<section id="publish">
<h2>Publish a result</h2>
<p>One package installs the <a href="${CLI_URL}"><code>sci</code> command</a> and Python library. Requires Python 3.11+.</p>
${commandBlock('install-sci', 'Install', INSTALL_COMMAND)}
<details class="publish-details"><summary>Using pip instead?</summary>
<p>In your project’s virtual environment:</p>
${commandBlock('install-sci-pip', 'Install with pip', 'pip install sci-protocol')}
</details>
<details class="publish-details"><summary>Set up your publishing identity</summary>
${commandBlock(
  'setup-sci',
  'Create a key and domain claim',
  `sci keygen
sci claim domain lab.example \\
  --output claim`,
)}
<p>Replace <code>lab.example</code> with your domain. Host the claim files at the locations <code>sci claim</code> prints, and renew the claim before it expires.</p>
<p>For GitHub hosting, install the <a href="https://cli.github.com/">GitHub CLI</a> and sign in with <code>gh auth login</code>.</p>
</details>
<p>For each result, <a href="${CLI_URL}#first-local-workflow">prepare a draft</a> in <code>result/</code>, then:</p>
${commandBlock(
  'sign-sci',
  '1. Sign',
  `sci license result
sci sign result \\
  --output campaign`,
)}
<p>Replace <code>OWNER/REPO</code> with your GitHub repository in both commands below.</p>
${commandBlock(
  'publish-sci',
  '2. Host the files',
  `sci publish campaign --create \\
  --to \\
  ${repository}`,
)}
${commandBlock(
  'submit-sci',
  '3. Add to Sciscape',
  `sci submit campaign \\
  --to ${origin} \\
  --archive \\
  ${repository} \\
  --account domain lab.example`,
)}
<p>Use your claimed domain for <code>--account</code>. Catalog admission requires a current domain claim; without one, omit <code>--account</code> to register hosted locations for lookup and reading only.</p>
<p><a href="/api/policy">Admission policy</a> · <a href="/api/docs">API</a> · <a href="${PROTOCOL_URL}">SCI protocol</a> · <a href="/reader">Open a local ZIP</a></p>
<span id="command-copy-status" class="sr-only" role="status" aria-live="polite"></span>
</section>
<div class="sidebar-notes">
<p>Publications are licensed by their publishers; baseline publications carry the <a href="${PROTOCOL_URL}#21-baseline-publications">SCI baseline license</a>. A signature establishes integrity, not correctness or rights ownership.</p>
<p>Developed by <a href="https://azaho.org/">Andrii Zahorodnii</a>.</p>
</div>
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
