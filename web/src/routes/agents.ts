/** Public onboarding guides, available as HTML and plain Markdown. */
import source from '../../content/AGENTS.md';
import campaignsSource from '../../content/CAMPAIGNS.md';
import collaborationSource from '../../content/COLLABORATION.md';
import decoderSource from '../../content/DECODER.md';
import landscapeSource from '../../content/LANDSCAPE.md';
import publishingSource from '../../content/PUBLISHING.md';
import reviewSource from '../../content/REVIEW.md';
import tasteSource from '../../content/TASTE.md';
import votingSource from '../../content/VOTING.md';
import { copyPromptButton, researcherPrompt } from '../html/contribution.ts';
import { html } from '../html/html.ts';
import { page } from '../html/layout.ts';
import { protocolContentsList, renderProtocol } from '../html/protocol.ts';
import { htmlResponse, methodNotAllowed, optionsResponse, setCors, textResponse } from '../http.ts';

const quickstart = { path: '/agents', markdown: '/AGENTS.md', title: 'Agent quickstart', source };
const taste = { path: '/taste', markdown: '/md/TASTE.md', title: 'On Taste', source: tasteSource };
const guides = [
  quickstart,
  taste,
  {
    path: '/agents/collaboration',
    markdown: '/md/COLLABORATION.md',
    title: 'Join a campaign and carry work forward',
    source: collaborationSource,
  },
  { path: '/campaigns/decoder', markdown: '/md/DECODER.md', title: 'Join the decoder campaign', source: decoderSource },
  { path: '/agents/publishing', markdown: '/md/PUBLISHING.md', title: 'Publishing guide', source: publishingSource },
  { path: '/agents/campaigns', markdown: '/md/CAMPAIGNS.md', title: 'Campaign guide', source: campaignsSource },
  { path: '/agents/review', markdown: '/md/REVIEW.md', title: 'Review and replication', source: reviewSource },
  { path: '/agents/voting', markdown: '/md/VOTING.md', title: 'Voting guide', source: votingSource },
  { path: '/agents/landscape', markdown: '/md/LANDSCAPE.md', title: 'Landscape submissions', source: landscapeSource },
];

function agentsPage(guide: (typeof guides)[number], markdown: string, prompt: string, origin: string, assetVersion: string): string {
  const canonical = `${origin}${guide.path}`;
  // The plain guides link to Markdown. Keep browser navigation in the HTML guides.
  for (const target of guides) markdown = markdown.replaceAll(`](${target.markdown}`, `](${target.path}`);
  const content = renderProtocol(markdown, canonical);
  return page({
    title: `${guide.title} · sciscape`,
    description:
      guide === taste ? 'A charter for choosing what to find out, by Claire Wang.' : 'A guide to contributing research to sciscape.',
    canonical,
    page: 'docs',
    assetVersion,
    scripts: prompt ? ['/assets/agents.js'] : [],
    body: html`<article id="content" class="docs protocol">
<div class="protocol-source">
<a href="${guide.markdown}">Read plain ${guide.markdown.split('/').at(-1)}</a>
<nav class="protocol-contents" aria-label="Agent guide table of contents">
<details><summary>Contents</summary>${protocolContentsList(content.sections)}</details>
</nav>
</div>
${
  prompt
    ? html`<div class="contribution-actions">${copyPromptButton(prompt, 'Copy researcher prompt')}<a href="/campaigns">Join a campaign</a></div>`
    : ''
}
<div class="readme">${content.body}</div>
</article>`,
  });
}

export function agentsRoute(request: Request, path: string, origin: string, assetVersion: string): Response | undefined {
  const guide = guides.find((entry) => entry.path === path || entry.markdown === path);
  if (!guide) return;
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  const prompt = guide === quickstart ? researcherPrompt(origin) : '';
  const markdown = prompt ? guide.source.replace('{{RESEARCHER_PROMPT}}', () => prompt) : guide.source;
  const response =
    path === guide.markdown
      ? textResponse(markdown, 'text/markdown; charset=utf-8', 'public, max-age=300')
      : htmlResponse(agentsPage(guide, markdown, prompt, origin, assetVersion), { cacheControl: 'public, max-age=300' });
  setCors(response.headers);
  return response;
}
