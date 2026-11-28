/** `GET /api/protocol`: the SCI specification used by this release. */
import { html } from '../html/html.ts';
import { GITHUB_ICON, page } from '../html/layout.ts';
import { protocolContentsList, renderProtocol } from '../html/protocol.ts';
import { PINNED_PROTOCOL_URL } from '../shared/protocol.ts';
import source from '../vendor/protocol/README.md';

let content: ReturnType<typeof renderProtocol> | undefined;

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
${protocolContentsList(content.sections)}
</details>
</nav>
</div>
<div class="readme">${content.body}</div>
</article>`,
  });
}
