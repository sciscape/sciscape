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

function renderCall(call: ResearchCall, index: number) {
  return html`<article class="research-call" id="${call.id}" aria-labelledby="${call.id}-title">
<header class="call-heading"><p class="call-meta"><span>${String(index).padStart(2, '0')}</span> ${call.field}</p>
<h3 id="${call.id}-title"><a href="#${call.id}">${call.title}</a></h3></header>
<div class="call-contribution">
<h4>What we need</h4>
<ul>${call.needs.map((need) => html`<li>${need}</li>`)}</ul>
<p class="call-who"><strong>Who can help.</strong> ${call.who}</p>
<div class="call-first"><h4>How to respond</h4><p>${call.reply}</p></div>
<a class="call-respond" href="${callResponseUrl(call)}">${call.action}</a>
<p class="call-response-note">The response form is public. Describe availability; keep restricted records private.</p>
</div>
<div class="call-story">
<p class="call-status">${call.status}</p>
<h4>What this would answer</h4><p>${call.question}</p>
<p class="call-finding"><strong>Reported evidence.</strong> ${call.finding}</p>
<p class="call-rationale"><strong>Rationale.</strong> ${call.rationale}</p>
<p class="call-sources">${join(
    call.sources.map((source) => html`<a href="${source.url}">${source.title}</a>`),
    ' · ',
  )}</p>
<details class="call-evidence"><summary>Proposed analysis and limitations</summary>
<dl><dt>Next research step</dt><dd>${call.first}</dd>
<dt>Expected output</dt><dd>${call.deliver}</dd>
<dt>Limitations</dt><dd>${call.boundary}</dd></dl>
</details>
${
  call.comparison
    ? html`<figure class="call-comparison">
<figcaption>${call.comparison.title}</figcaption>
${call.comparison.paths.map((path) => html`<div class="call-comparison-path"><span class="call-comparison-label">${path.label}</span><ol>${path.steps.map((step) => html`<li>${step}</li>`)}</ol></div>`)}
<p>${call.comparison.note}</p></figure>`
    : ''
}
</div>
</article>`;
}

export function callsMarkdown(): string {
  return `${[
    '# Calls for data',
    'Experimental setups, compute and scientific input are welcome too.',
    callsIntro,
    `Reviewed ${callsReviewed}. [Contributor page](https://sciscape.io/calls) · [Selection guide](https://sciscape.io/taste)`,
    ...callSections.flatMap((section) => [
      `## ${section.title}`,
      section.intro,
      ...section.items.flatMap((call) => [
        `### ${call.title}`,
        `${call.field} · ${call.status}`,
        `**What we need:**\n${call.needs.map((need) => `- ${need}`).join('\n')}`,
        `**Who can help:** ${call.who}`,
        `**How to respond:** ${call.reply}`,
        `[${call.action}](${callResponseUrl(call)})`,
        `**What this would answer:** ${call.question}`,
        `**Rationale:** ${call.rationale}`,
        `**Next research step:** ${call.first}`,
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
            title: 'Calls for data · sciscape',
            description: 'Contribute data, experimental setups, compute or scientific insights to questions raised by Sciscape research.',
            canonical: `${origin}/calls`,
            page: 'calls',
            heading: html`<span class="header-title">Contribute</span>`,
            assetVersion,
            body: html`<div id="content" class="calls-page">
<header class="calls-intro">
<p class="calls-kicker">Research collaborations <span>Literature reviewed ${callsReviewed}</span></p>
<h1>Calls for data</h1>
<p class="calls-deck">Experimental setups, compute and scientific input are welcome too.</p>
<p class="calls-description">${callsIntro}</p>
<div class="calls-intro-actions"><a class="call-respond" href="#data">Browse data requests</a><a href="${callsResponse}">Offer a contribution</a><a href="mailto:hi@sciscape.io">Contact Sciscape</a></div>
<p class="calls-context">Selected from <a href="/landscape">Landscape</a> and recent Sciscape publications.</p>
</header>
<nav class="calls-jump" aria-label="Ways to contribute">${callSections.map(
              (section, i) => html`
<a href="#${section.id}"><span class="calls-jump-number">0${i + 1}</span><span><strong>${section.title}</strong><small>${section.audience} · ${section.items.length} ${section.items.length === 1 ? 'question' : 'questions'}</small></span><span aria-hidden="true">↓</span></a>`,
            )}</nav>
<div class="calls-reading-note"><p>Start with a description of what you can offer. An archive link or data dictionary is enough.</p><a href="/md/CALLS.md">Markdown version</a></div>
${callSections.map(
  (section, i) => html`<section class="calls-section" id="${section.id}" aria-labelledby="${section.id}-title">
<header class="calls-section-heading"><p class="calls-kicker">0${i + 1} / ${section.audience}</p><h2 id="${section.id}-title">${section.title}</h2><p>${section.intro}</p></header>
${section.items.map((call) => renderCall(call, ++index))}
</section>`,
)}
<section class="calls-selection" aria-labelledby="selection-title"><div><p class="calls-kicker">Selection criteria</p><h2 id="selection-title">Basis for selection</h2><a href="/taste">Research-selection criteria</a></div><div><p>${selectionIntro}</p><p class="calls-disclosure">Compiled with AI assistance. Scientific claims are attributed to the source publications.</p>
<details><summary>Deferred requests and reasons</summary><ul>${deferredCalls.map((call) => html`<li><a href="${call.url}">${call.title}</a>: ${call.reason}</li>`)}</ul></details></div></section>
<section class="calls-help" aria-labelledby="help-title"><h2 id="help-title">Contribute data, resources or insights</h2>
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
