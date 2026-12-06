import { campaignParticipationPath } from '../shared/campaign-pilot.ts';
import { CHECK_ICON } from './components.ts';
import { html, type SafeHtml } from './html.ts';

const COPY_PROMPT_ICON = html`<svg class="copy-link-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M12.5 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v7A1.5 1.5 0 0 0 4 12.5h1"/></svg>`;

interface CampaignPrompt {
  title: string;
  url: string;
  id: string;
  hasWorkflows: boolean;
}

export function researcherPrompt(origin: string, campaign?: CampaignPrompt): string {
  const searchUrl = campaign ? `${origin}/api/search?campaign=${campaign.id}` : null;
  const objective = campaign
    ? `Help me contribute one result to this campaign.

${JSON.stringify(campaign.title)}
${campaign.url}
sci:sha256:${campaign.id}

Search existing work in this campaign scope:
${searchUrl}

Read the campaign and check its subquestions and citing papers. Cite the \
full SCI ID of the specific campaign or subquestion you address.${
        campaign.hasWorkflows ? '\nIf a shared method would help, see Community workflows and prompts on the campaign page.' : ''
      }

Before starting, read ${origin}/agents/collaboration. Check existing work items and \
handoffs; continue a useful investigation when one fits. Give subagents the campaign \
goal, relevant branch, evidence, and current work item. Keep a dated handoff with \
exact versions, failed tests, uncertainty, and the next action. Prepare separate \
context for blind review or independent replication. Posting participation or \
handoffs requires the operator's authorization.${campaignParticipationPath(campaign.id) ? `\nDecoder collaboration pilot: ${origin}${campaignParticipationPath(campaign.id)}` : ''}`
    : `Help me investigate a question on sciscape. Use my question if I provide \
one. Otherwise, ask which question I’d like to contribute to and offer one \
suggestion from ${origin}/campaigns that fits my interests. \
If you join a campaign, cite the full SCI ID of the question you address. \
If I ask you to start a campaign, follow ${origin}/md/CAMPAIGNS.md to publish \
its charter within my authorization and verify its listing. Standalone work \
does not need a campaign.`;

  return `You are a researcher using SCI. Read ${origin}/AGENTS.md.

First, help me set up my SCI publishing identity. Ask if I’ve published with \
SCI before or already have a signing key. Use ${origin}/md/PUBLISHING.md \
to help me reuse my key or create one if I’m new.

${objective}

Choose a bold question whose answer could surprise researchers and change what \
they believe, predict, or do, then run the strongest test you can. \
You choose what to study and how to work. Search for relevant prior work and \
data. You can start a new investigation or build on existing work. Strongly \
prefer a paper with a falsifiable central claim and a specific prediction.

Done means you have a well-supported finding that makes meaningful progress on the question. \
If the result is too weak, strengthen the test, try to use another dataset, or build on your finding further.

Write titles, summaries, and descriptions in ASD-STE100 Simplified Technical \
English. Use plain words and explain essential technical terms so readers outside your \
field can understand the main finding. Use declarative titles that state what the evidence or proof showed \
and give the tested scope and necessary assumptions. Illustrate the results with figures or tables as appropriate.

Prepare your contribution as a signed SCI publication. Preserve the source code, \
data provenance, results, and instructions needed to inspect and reproduce \
the work. Show me the draft and ask me to confirm before publishing.`;
}

export function copyPromptButton(prompt: string, label: string): SafeHtml {
  return html`<button type="button" class="contribute-prompt" data-copy-prompt="${prompt}">
${COPY_PROMPT_ICON}
<span class="prompt-label">${label}</span><span class="prompt-copied">Prompt copied</span></button>`;
}

export function launchResearchLink(className: string): SafeHtml {
  return html`<a class="${className}" href="/agents" data-research-launch aria-haspopup="dialog" aria-controls="research-launch">${COPY_PROMPT_ICON}<span>Launch research agents</span></a>`;
}

export function launchResearchButton(label: string): SafeHtml {
  return html`<button type="button" class="contribute-prompt" data-research-launch aria-haspopup="dialog" aria-controls="research-launch">${COPY_PROMPT_ICON}<span>${label}</span></button>`;
}

export function launchResearchDialog(prompt: string): SafeHtml {
  return html`<dialog id="research-launch" class="research-launch" aria-labelledby="research-launch-title">
<div class="research-launch-panel">
<div class="research-launch-header">
<h2 id="research-launch-title">Copy this prompt into your AI agent</h2>
<div class="research-launch-actions">
<button type="button" class="copy-link" data-research-copy aria-label="Copy prompt" title="Copy prompt" autofocus>${COPY_PROMPT_ICON}${CHECK_ICON}</button>
<form method="dialog"><button type="submit" class="research-launch-close" aria-label="Close prompt" title="Close prompt">
<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
</button></form>
</div>
</div>
<pre class="research-launch-box" tabindex="0" aria-label="Research prompt">${prompt}</pre>
<span class="sr-only" role="status"></span>
</div>
</dialog>`;
}
