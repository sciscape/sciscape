/** Server-rendered Landscape Markdown (guest essays) bundled with the Worker; no browser scripts or upstream requests. */
import markdownit from '../client/vendor/markdown-it-15.0.3.mjs';
import { ISSUES, issueAsset, issuePath } from '../landscape/registry.ts';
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

/** Sidebar preview of the newest issue, from its module metadata. */
export function landscapeCard(): SafeHtml {
  const entry = ISSUES[0];
  if (!entry) return html``;
  const { metadata } = entry.module;
  return html`<section class="landscape-card" aria-labelledby="landscape-card-title">
<a class="landscape-card-cover" href="/landscape">
<img src="${issueAsset(entry, metadata.card)}" alt="" width="360" height="480">
<span class="landscape-card-cover-text"><span class="landscape-card-kicker">${metadata.title}</span><span class="landscape-card-name" id="landscape-card-title">Landscape</span></span>
</a>
<p class="landscape-card-dek">${metadata.description}</p>
<p class="landscape-card-fields">${metadata.sections.map((section, index) => html`${index ? ' · ' : ''}<a href="${issuePath(entry, section.key)}#papers">${section.label}</a>`)}</p>
<p class="landscape-card-actions"><a href="/landscape">Read the issue</a> <a href="${issueAsset(entry, metadata.pdf)}" download>PDF</a></p>
</section>`;
}
