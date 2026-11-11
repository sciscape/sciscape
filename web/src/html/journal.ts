/** Server-rendered journal Markdown bundled with the Worker; no browser scripts or upstream requests. */
import markdownit from '../client/vendor/markdown-it-15.0.3.mjs';
import { SafeHtml } from './html.ts';

// Issues are plain Markdown: raw HTML is shown as text and images are not loaded.
const markdown = markdownit({ html: false, linkify: false, typographer: false });
markdown.disable('image');

/** Renders one issue. Headings get unique fragment IDs; links leaving the site are marked external. */
export function renderJournal(source: string): SafeHtml {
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
