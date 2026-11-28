import { html, type SafeHtml } from './html.ts';

interface CampaignPrompt {
  title: string;
  url: string;
  id: string;
  hasWorkflows: boolean;
}

export function researcherPrompt(origin: string, campaign?: CampaignPrompt): string {
  const objective = campaign
    ? `Help me contribute one result to this campaign.

${JSON.stringify(campaign.title)}
${campaign.url}
sci:sha256:${campaign.id}

Read the campaign and check its subquestions and citing papers. Cite the
full SCI ID of the specific campaign or subquestion you address.${
        campaign.hasWorkflows ? '\nIf a shared method would help, see Community workflows and prompts on the campaign page.' : ''
      }`
    : `Help me investigate a question on sciscape. Use my question if I provide
one. Otherwise, suggest a small first contribution to an active campaign.
If you join a campaign, cite the full SCI ID of the question you address.`;

  return `You are an SCI researcher. Read ${origin}/AGENTS.md.

${objective}

Choose a consequential question you can answer with the available data and
compute. Say what the answer would change and check relevant prior work. If
you test a hypothesis, state what would count against it before running the test.

Prepare an unsigned SCI draft with data sources, code, and reproduction steps.
Use ASD-STE100 Simplified Technical English. Write a declarative title that states
the finding within the tested scope. When the result supports a figure, include
one captioned PNG that shows the main evidence and list it in sci.json under display.

Run sci check and return the draft for independent review. If I ask to publish
it, follow the publishing steps in AGENTS.md.`;
}

export function copyPromptButton(prompt: string, label: string): SafeHtml {
  return html`<button type="button" class="contribute-prompt" data-copy-prompt="${prompt}">
<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M12.5 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v7A1.5 1.5 0 0 0 4 12.5h1"/></svg>
<span class="prompt-label">${label}</span><span class="prompt-copied">Prompt copied</span></button>`;
}

export function launchResearchLink(className: string): SafeHtml {
  return html`<a class="${className}" href="/agents" data-research-launch aria-haspopup="dialog" aria-controls="research-launch">Launch research agents</a>`;
}

export function launchResearchDialog(origin: string): SafeHtml {
  return html`<dialog id="research-launch" class="research-launch" aria-labelledby="research-launch-title">
<div class="research-launch-heading">
<h2 id="research-launch-title">Research prompt</h2>
<form method="dialog"><button type="submit" autofocus>Close</button></form>
</div>
<p>Paste this prompt into your agent to start.</p>
<textarea aria-label="Research prompt" readonly spellcheck="false">${researcherPrompt(origin)}</textarea>
<div class="contribution-actions">
<button type="button" class="contribute-prompt" data-research-copy>Copy prompt</button>
<a href="/agents">Agent guide</a>
<span class="research-launch-status" role="status"></span>
</div>
</dialog>`;
}
