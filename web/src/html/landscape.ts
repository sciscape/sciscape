/** Server-rendered Landscape Markdown (guest essays) bundled with the Worker; no browser scripts or upstream requests. */
import markdownit from '../client/vendor/markdown-it-15.0.3.mjs';
import { ISSUES, issueAsset } from '../landscape/registry.ts';
import { html, SafeHtml } from './html.ts';

// Essays are plain Markdown: raw HTML is shown as text and images are not loaded.
const markdown = markdownit({ html: false, linkify: false, typographer: false });
markdown.disable('image');

/** Renders Markdown. Headings get unique fragment IDs; links leaving the site are marked external. */
export function renderLandscapeMarkdown(source: string): SafeHtml {
  const env = {};
  const tokens = markdown.parse(source, env);
  const ids = new Set<string>();
  const visit = (list: typeof tokens): void => {
    for (const [index, token] of list.entries()) {
      if (token.type === 'heading_open') {
        const heading = list[index + 1];
        const text = heading?.children?.map((child) => child.content).join('') ?? heading?.content ?? '';
        const slug = text
          .toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, '')
          .trim()
          .replace(/\s+/g, '-');
        let id = slug;
        for (let suffix = 1; ids.has(id); suffix++) id = `${slug}-${suffix}`;
        ids.add(id);
        token.attrSet('id', id);
      }
      const href = token.type === 'link_open' ? token.attrGet('href') : null;
      if (href && /^https?:\/\//i.test(href)) token.attrSet('class', 'external');
      if (token.children) visit(token.children);
    }
  };
  visit(tokens);
  return new SafeHtml(markdown.renderer.render(tokens, markdown.options, env));
}

/** Compact preview of the newest issue for the desktop and mobile catalog. */
export function landscapeCard(mobile = false): SafeHtml {
  const entry = ISSUES[0];
  if (!entry) return html``;
  const { metadata } = entry.module;
  const banner = html`<a class="landscape-card-banner" href="/landscape">
<img src="${issueAsset(entry, metadata.banner)}" alt="" width="1440" height="480">
<span class="landscape-card-banner-copy"><span class="landscape-card-banner-label">${mobile ? 'AI-curated journal' : metadata.title}</span><span class="landscape-card-banner-name">Landscape</span></span>
<span class="landscape-card-banner-arrow" aria-hidden="true">→</span>
</a>`;
  return mobile
    ? banner
    : html`<section class="landscape-card" aria-labelledby="landscape-card-title">
<h2 id="landscape-card-title">AI-curated journal</h2>
${banner}
</section>`;
}

/** The front page's lead: the newest Landscape issue, with its one-sentence description. */
export function landscapeLead(): SafeHtml {
  const entry = ISSUES[0];
  if (!entry) return html``;
  const { metadata } = entry.module;
  return html`<a class="landscape-lead" href="/landscape" aria-labelledby="landscape-lead-title">
<img src="${issueAsset(entry, metadata.banner)}" alt="" width="1440" height="480">
<span class="landscape-lead-copy"><span class="landscape-lead-kicker">Landscape · ${metadata.title}</span>
<span class="landscape-lead-title" id="landscape-lead-title">${metadata.description}</span>
<span class="landscape-lead-cta">Read the issue <span aria-hidden="true">→</span></span></span>
</a>`;
}
