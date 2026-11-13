/** `GET /api/protocol`: the SCI specification used by this release. */
import { html, type SafeHtml } from '../html/html.ts';
import { GITHUB_ICON, page } from '../html/layout.ts';
import { type ProtocolSection, renderProtocol } from '../html/protocol.ts';
import { PINNED_PROTOCOL_URL } from '../shared/protocol.ts';
import source from '../vendor/protocol/README.md';

let content: ReturnType<typeof renderProtocol> | undefined;

function contentsList(sections: readonly ProtocolSection[]): SafeHtml {
  return html`<ol>${sections.map((section) => html`<li><a href="#${section.id}">${section.text}</a>${section.children.length ? contentsList(section.children) : ''}</li>`)}</ol>`;
}

export function protocolPage(origin: string, assetVersion: string): string {
  content ??= renderProtocol(source);
  return page({
    title: 'SCI protocol · sciscape',
    description: 'The SCI protocol specification used by this sciscape release.',
    canonical: `${origin}/api/protocol`,
    page: 'docs',
    assetVersion,
    body: html`<article id="content" class="docs protocol">
<div class="protocol-source">
<a href="${PINNED_PROTOCOL_URL}">${GITHUB_ICON}<span>View protocol specification on GitHub</span></a>
<nav class="protocol-contents" aria-label="Protocol table of contents">
<details>
<summary>Contents</summary>
${contentsList(content.sections)}
</details>
</nav>
</div>
<div class="readme">${content.body}</div>
</article>`,
  });
}
