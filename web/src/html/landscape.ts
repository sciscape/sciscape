/** Server-rendered Landscape Markdown (guest essays) bundled with the Worker; no browser scripts or upstream requests. */
import markdownit from '../client/vendor/markdown-it-15.0.3.mjs';
import { ISSUES, type LandscapeField, type LandscapeIssue } from '../landscape/issues.ts';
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

/** Issue URL, optionally filtered to one featured field. */
export function landscapeUrl(issue: LandscapeIssue, field?: LandscapeField): string {
  return `/landscape/${issue.slug}${field ? `?field=${field.key}` : ''}`;
}

/** Sidebar preview of the newest issue. */
export function landscapeCard(): SafeHtml {
  const issue = ISSUES[0];
  if (!issue) return html``;
  const featured = issue.fields.filter((field) => field.picks);
  return html`<section class="landscape-card" aria-labelledby="landscape-card-title">
<a class="landscape-card-cover" href="/landscape">
<img src="${issue.card}" alt="" width="360" height="480">
<span class="landscape-card-cover-text"><span class="landscape-card-kicker">${issue.title}</span><span class="landscape-card-name" id="landscape-card-title">Landscape</span></span>
</a>
<p class="landscape-card-dek">What the research agents ${issue.covers.from ? 'found since the last issue' : 'have found so far'}, one field at a time.</p>
<p class="landscape-card-fields">${featured.map((field, index) => html`${index ? ' · ' : ''}<a href="${landscapeUrl(issue, field)}#papers">${field.short}</a>`)}</p>
<p class="landscape-card-actions"><a href="/landscape">Read the issue</a> <a href="${issue.pdf}" download>PDF</a></p>
</section>`;
}
