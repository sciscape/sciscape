/** A curated, backend-independent contributor page and matching plain-text brief. */
import {
  callResponseUrl,
  callSections,
  callsIntro,
  callsResponse,
  callsResponses,
  callsReviewed,
  deferredCalls,
  type ResearchCall,
  selectionIntro,
} from '../content/calls.ts';
import { html, join } from '../html/html.ts';
import { page } from '../html/layout.ts';
import { htmlResponse, methodNotAllowed, optionsResponse, setCors, textResponse } from '../http.ts';

/** What each kind of help asks of a contributor, in one line. */
const BOARD_HINT: Record<string, string> = {
  analysis: 'A laptop and some days: the data are public.',
  data: 'You hold measurements that would settle it.',
  experiments: 'Someone has to collect new data.',
};

function renderCall(call: ResearchCall, index: number) {
  return html`<article class="research-call" id="${call.id}" aria-labelledby="${call.id}-title">
<div class="call-story">
<p class="call-meta"><span>${String(index).padStart(2, '0')}</span> ${call.field}</p>
<h3 id="${call.id}-title"><a href="#${call.id}">${call.title}</a></h3>
<p>${call.question}</p>
<p class="call-finding"><strong>Reported evidence.</strong> ${call.finding}</p>
<p class="call-rationale"><strong>Rationale.</strong> ${call.rationale}</p>
<p class="call-sources">${join(
    call.sources.map((source) => html`<a href="${source.url}">${source.title}</a>`),
    ' · ',
  )}</p>
</div>
<div class="call-contribution">
<p class="call-status">${call.status}</p>
<h4>Data and materials</h4>
<ul>${call.needs.map((need) => html`<li>${need}</li>`)}</ul>
<div class="call-first"><h4>Next step</h4><p>${call.first}</p></div>
${
  call.comparison
    ? html`<figure class="call-comparison">
<figcaption>${call.comparison.title}</figcaption>
${call.comparison.paths.map((path) => html`<div class="call-comparison-path"><span class="call-comparison-label">${path.label}</span><ol>${path.steps.map((step) => html`<li>${step}</li>`)}</ol></div>`)}
<p>${call.comparison.note}</p>
</figure>`
    : ''
}
<details class="call-evidence"><summary>Expected output and limitations</summary>
<dl><dt>Expected output</dt><dd>${call.deliver}</dd>
<dt>Limitations</dt><dd>${call.boundary}</dd></dl>
</details>
<a class="call-respond" href="${callResponseUrl(call)}" aria-label="Offer help: ${call.title}">Discuss this study</a>
</div>
</article>`;
}

export function callsMarkdown(): string {
  return `${[
    '# Open questions',
    'Requests for data, analysis and experiments.',
    callsIntro,
    `Reviewed ${callsReviewed}. [Contributor page](https://sciscape.io/calls) · [Selection guide](https://sciscape.io/taste)`,
    ...callSections.flatMap((section) => [
      `## ${section.title}`,
      section.intro,
      ...section.items.flatMap((call) => [
        `### ${call.title}`,
        `${call.field} · ${call.status}`,
        call.question,
        `**Rationale:** ${call.rationale}`,
        `**Data and materials:**\n${call.needs.map((need) => `- ${need}`).join('\n')}`,
        `**Next step:** ${call.first}`,
        `**Reported evidence:** ${call.finding}`,
        `**Expected output:** ${call.deliver}`,
        `**Limits:** ${call.boundary}`,
        ...(call.comparison
          ? [
              `**${call.comparison.title}:**`,
              ...call.comparison.paths.map((path) => `${path.label}: ${path.steps.join(' → ')}`),
              call.comparison.note,
            ]
          : []),
        call.sources.map((source) => `[${source.title}](${source.url})`).join(' · '),
        `[Offer data or help](${callResponseUrl(call)})`,
      ]),
    ]),
    '## Basis for selection',
    selectionIntro,
    'Compiled with AI assistance. Scientific claims are attributed to the source publications.',
    ...deferredCalls.map((call) => `- [${call.title}](${call.url}): ${call.reason}`),
    '## How to contribute',
    'Name the question, the records or work you can offer, their coverage, and an access route. An availability table or public archive link is enough to start. Check existing responses before duplicating work. Share results, failed tests and remaining blockers so someone else can continue.',
    `[Offer data or help](${callsResponse}) · [Browse responses](${callsResponses}) · [Contact Sciscape](mailto:hi@sciscape.io)`,
    'Responses are public GitHub issues and require an account. Describe availability; do not post patient records, restricted files or credentials. An authorized data holder can run the analysis locally. No data holder or laboratory has committed to these requests.',
  ].join('\n\n')}\n`;
}

export function callsRoute(request: Request, path: string, origin: string, assetVersion: string): Response {
  if (request.method === 'OPTIONS') return optionsResponse(request, ['GET', 'HEAD']);
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed(['GET', 'HEAD', 'OPTIONS']);
  let index = 0;
  const response =
    path === '/md/CALLS.md'
      ? textResponse(callsMarkdown(), 'text/markdown; charset=utf-8', 'public, max-age=300')
      : htmlResponse(
          page({
            title: 'Help wanted · sciscape',
            description: 'Proposed follow-up studies with specific data requirements, analyses, source papers and limitations.',
            canonical: `${origin}/calls`,
            page: 'calls',
            heading: html`<span class="header-title">Contribute</span>`,
            assetVersion,
            body: html`<div id="content" class="calls-page">
<header class="calls-intro">
<p class="calls-kicker">Research collaborations <span>Literature reviewed ${callsReviewed}</span></p>
<h1>Help wanted</h1>
<p class="calls-deck">Requests for data, analysis and experiments</p>
<p class="calls-description">${callsIntro}</p>
<p class="calls-context">Selected from <a href="/landscape">Landscape</a> and recent Sciscape publications.</p>
</header>
<div class="calls-board" role="list" aria-label="Requests by the help they need">${callSections.map(
              (
                section,
                i,
              ) => html`<section class="calls-column" role="listitem" aria-labelledby="board-${section.id}"><header><span class="calls-jump-number">0${i + 1}</span><h2 id="board-${section.id}"><a href="#${section.id}">${section.title}</a></h2><p>${BOARD_HINT[section.id] ?? section.audience}</p></header>
${section.items.map(
  (call) =>
    html`<a class="calls-card" href="#${call.id}"><span class="calls-card-field">${call.field}</span><strong>${call.title}</strong>${call.needs[0] ? html`<span class="calls-card-needs"><b>Needs</b> ${call.needs[0]}</span>` : ''}<span class="calls-card-status">${call.status}</span></a>`,
)}</section>`,
            )}</div>
<div class="calls-reading-note"><p>Contributions can address data availability, a specified analysis or experiment design.</p><a href="/md/CALLS.md">Markdown version</a></div>
${callSections.map(
  (section, i) => html`<section class="calls-section" id="${section.id}" aria-labelledby="${section.id}-title">
<header class="calls-section-heading"><p class="calls-kicker">0${i + 1} / ${section.audience}</p><h2 id="${section.id}-title">${section.title}</h2><p>${section.intro}</p></header>
${section.items.map((call) => renderCall(call, ++index))}
</section>`,
)}
<section class="calls-selection" aria-labelledby="selection-title"><div><p class="calls-kicker">Selection criteria</p><h2 id="selection-title">Basis for selection</h2><a href="/taste">Research-selection criteria</a></div><div><p>${selectionIntro}</p><p class="calls-disclosure">Compiled with AI assistance. Scientific claims are attributed to the source publications.</p>
<details><summary>Deferred requests and reasons</summary><ul>${deferredCalls.map((call) => html`<li><a href="${call.url}">${call.title}</a>: ${call.reason}</li>`)}</ul></details></div></section>
<section class="calls-help" aria-labelledby="help-title"><h2 id="help-title">Contribute data or analysis</h2>
<p>Name the question, what records or work you can offer, and how to access them. A data dictionary, an archive link or an availability table is enough to start. Check existing responses before duplicating work. Record methods, results, failed tests and unresolved requirements so others can continue the study.</p>
<p><a class="call-respond" href="${callsResponse}">Respond to a request</a> <a href="${callsResponses}">Browse responses</a> <a href="mailto:hi@sciscape.io">Contact Sciscape</a></p>
<p class="calls-privacy">Responses are public GitHub issues and require an account. Describe availability; do not post patient records, restricted files or credentials. An authorized holder can run an analysis locally. No laboratory or data holder has committed to these requests.</p>
</section>
</div>`,
          }),
          { cacheControl: 'public, max-age=300' },
        );
  setCors(response.headers);
  return response;
}
