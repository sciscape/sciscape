/** Server-rendered, bundled protocol Markdown; no browser scripts or upstream requests. */
import markdownit, { type Token } from '../client/vendor/markdown-it-15.0.3.mjs';
import { PINNED_PROTOCOL_URL } from '../shared/protocol.ts';
import { escapeHtml, html, SafeHtml } from './html.ts';

const markdown = markdownit({ html: true, linkify: false, typographer: false });
markdown.disable('image');
// The specification uses <br> in tables. Escape all other source HTML.
markdown.renderer.rules.html_inline = (tokens, index) => {
  const content = tokens[index]?.content ?? '';
  return /^<br\s*\/?\s*>$/i.test(content) ? '<br>' : escapeHtml(content);
};
markdown.renderer.rules.html_block = (tokens, index) => escapeHtml(tokens[index]?.content ?? '');

export interface ProtocolSection {
  id: string;
  text: string;
  children: ProtocolSection[];
}

export function protocolContentsList(sections: readonly ProtocolSection[]): SafeHtml {
  return html`<ol>${sections.map((section) => html`<li><a href="#${section.id}">${section.text}</a>${section.children.length ? protocolContentsList(section.children) : ''}</li>`)}</ol>`;
}

export function renderProtocol(source: string, baseUrl = PINNED_PROTOCOL_URL): { body: SafeHtml; sections: ProtocolSection[] } {
  const env = {};
  const tokens = markdown.parse(source, env);
  const ids = new Set<string>();
  const sections: ProtocolSection[] = [];
  const parents: { level: number; section: ProtocolSection }[] = [];
  function rewriteLinks(tokens: Token[]): void {
    for (const token of tokens) {
      const href = token.type === 'link_open' ? token.attrGet('href') : null;
      if (href && !href.startsWith('#')) token.attrSet('href', new URL(href, baseUrl).href);
      if (token.children) rewriteLinks(token.children);
    }
  }
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'heading_open') continue;
    const heading = tokens[index + 1];
    const text = heading?.children?.map((child) => child.content).join('') ?? heading?.content ?? '';
    const slug = text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, '')
      .replace(/\s/g, '-');
    let id = slug;
    for (let suffix = 1; ids.has(id); suffix++) id = `${slug}-${suffix}`;
    ids.add(id);
    token.attrSet('id', id);
    const level = Number(token.tag.slice(1));
    if (level === 1) {
      parents.length = 0;
      continue;
    }
    while (parents.length && (parents.at(-1)?.level ?? 0) >= level) parents.pop();
    const section: ProtocolSection = { id, text, children: [] };
    (parents.at(-1)?.section.children ?? sections).push(section);
    parents.push({ level, section });
  }
  rewriteLinks(tokens);
  return { body: new SafeHtml(markdown.renderer.render(tokens, markdown.options, env)), sections };
}
