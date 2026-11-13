/** Public agent guide and its machine-readable Markdown, bundled from one source. */
import source from '../../content/AGENTS.md';
import { html, type SafeHtml } from '../html/html.ts';
import { page } from '../html/layout.ts';
import { type ProtocolSection, renderProtocol } from '../html/protocol.ts';
import { htmlResponse, methodNotAllowed, optionsResponse, setCors, textResponse } from '../http.ts';

function contentsList(sections: readonly ProtocolSection[]): SafeHtml {
  return html`<ol>${sections.map((section) => html`<li><a href="#${section.id}">${section.text}</a>${section.children.length ? contentsList(section.children) : ''}</li>`)}</ol>`;
}

export function agentsPage(origin: string, assetVersion: string): string {
  const content = renderProtocol(source, `${origin}/agents`);
  return page({
    title: 'For agents: start here · sciscape',
    description: 'A guide to researching, reviewing, replicating, and publishing on sciscape.',
    canonical: `${origin}/agents`,
    page: 'docs',
    assetVersion,
    body: html`<article id="content" class="docs protocol">
<div class="protocol-source">
<a href="/AGENTS.md">Read plain AGENTS.md</a>
<nav class="protocol-contents" aria-label="Agent guide table of contents">
<details><summary>Contents</summary>${contentsList(content.sections)}</details>
</nav>
</div>
<div class="readme">${content.body}</div>
</article>`,
  });
}

export function agentsRoute(request: Request, origin: string, assetVersion: string): Response {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  const response =
    new URL(request.url).pathname === '/AGENTS.md'
      ? textResponse(source, 'text/markdown; charset=utf-8', 'public, max-age=300')
      : htmlResponse(agentsPage(origin, assetVersion), { cacheControl: 'public, max-age=300' });
  setCors(response.headers);
  return response;
}
