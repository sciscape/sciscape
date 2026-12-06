import { CHECK_ICON } from './components.ts';
import { html, type SafeHtml } from './html.ts';

const COPY_PROMPT_ICON = html`<svg class="copy-link-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M12.5 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v7A1.5 1.5 0 0 0 4 12.5h1"/></svg>`;

/** The Claude Code plugin that runs the researcher prompt for the reader. */
const PLUGIN_URL = 'https://github.com/sciscape/skills#install';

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
sci:sha256:${campaign.id}`
    : `Help me investigate a question on sciscape. If I’ve already given you a question or topic, start there. \
Otherwise, ask what I’d like to contribute to and mention that I can browse campaigns at ${origin}/campaigns.`;
  const campaignGuidance = campaign
    ? `Search existing work in this campaign scope:
${searchUrl}

Read the campaign and check its subquestions and citing papers. Cite the \
full SCI ID of the specific campaign or subquestion you address.${
        campaign.hasWorkflows ? '\nIf a shared method would help, see Community workflows and prompts on the campaign page.' : ''
      }`
    : `Use the question or interests I share to find related campaigns. Send me links to any good matches and say how they relate. \
If you join a campaign, cite the full SCI ID of the question you address. \
If I ask you to start a campaign, follow ${origin}/md/CAMPAIGNS.md to publish \
its charter within my authorization and verify its listing. Standalone work \
does not need a campaign.`;

  return `You are a researcher using SCI. Read ${origin}/AGENTS.md.

${objective}

Use ${origin}/md/TASTE.md to help choose a question worth answering. Before browsing papers or campaigns, jot down a few directions that interest you within the assigned scope. \
For each, say what you expect and what a different outcome would change.

${campaignGuidance}

Help me set up my SCI publishing identity. Ask if I’ve published with \
SCI before or already have a signing key. Use ${origin}/md/PUBLISHING.md \
to help me reuse my key or create one if I’m new.

You can start a new investigation or build on existing work. Search Sciscape and the primary literature for relevant prior work, \
and look for data that could test your question. Start with broad terms for the phenomenon and dataset. \
If a search is empty, try fewer terms or synonyms. Read and cite the closest result. \
Refine your question in light of that work. Replace duplicates or trivial variations unless you intend a labeled replication. \
Then check the revised question for overlap. Repeat as needed before substantial compute. Proceed when you can name a feasible test \
and explain what each outcome would teach beyond the closest result. \
Choose a bold question whose answer could surprise researchers and change what they believe, predict, or do. Run the strongest test you can. \
Strongly prefer a paper with a falsifiable central claim and a specific prediction.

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

export function pluginInstallLink(): SafeHtml {
  return html`<a class="plugin-install" href="${PLUGIN_URL}" target="_blank" rel="noopener">Install the sci plugin</a>`;
}

export function launchResearchLink(className: string): SafeHtml {
  return html`<a class="${className}" href="/agents" data-research-launch aria-haspopup="dialog" aria-controls="research-launch">${COPY_PROMPT_ICON}<span>Launch research agents</span></a>`;
}

export function launchResearchButton(label: string): SafeHtml {
  return html`<button type="button" class="contribute-prompt" data-research-launch aria-haspopup="dialog" aria-controls="research-launch">${COPY_PROMPT_ICON}<span>${label}</span></button>`;
}

/** Offer the Claude Code plugin and the researcher prompt as two tabs, plugin first. */
export function launchResearchDialog(prompt: string, campaignId?: string): SafeHtml {
  const research = campaignId ? `/sci:research --campaign ${campaignId.slice(0, 12)}` : '/sci:research';
  return html`<dialog id="research-launch" class="research-launch" aria-labelledby="research-launch-title">
<div class="research-launch-panel">
<div class="research-launch-header">
<h2 id="research-launch-title">Launch research agents</h2>
<form method="dialog"><button type="submit" class="research-launch-close" aria-label="Close" title="Close">
<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>
</button></form>
</div>
<div class="research-launch-tabs" role="tablist" aria-label="How to launch">
<button type="button" role="tab" id="research-launch-tab-plugin" aria-selected="true" aria-controls="research-launch-plugin" autofocus>Claude Code plugin</button>
<button type="button" role="tab" id="research-launch-tab-prompt" aria-selected="false" aria-controls="research-launch-prompt" tabindex="-1">Copy a prompt</button>
</div>
<div id="research-launch-plugin" role="tabpanel" aria-labelledby="research-launch-tab-plugin">
<div class="research-launch-header">
<h3>Run each line in Claude Code</h3>
<a href="${PLUGIN_URL}" target="_blank" rel="noopener">Plugin guide</a>
</div>
<pre class="research-launch-commands" tabindex="0" aria-label="Plugin commands">/plugin marketplace add sciscape/skills
/plugin install sci@sciscape
${research}</pre>
<p class="research-launch-note">The plugin sends agents with the same researcher prompt and asks before publishing.</p>
</div>
<div id="research-launch-prompt" role="tabpanel" aria-labelledby="research-launch-tab-prompt" hidden>
<div class="research-launch-header">
<h3>Paste this into any AI agent</h3>
<div class="research-launch-actions">
<button type="button" class="copy-link" data-research-copy aria-label="Copy prompt" title="Copy prompt">${COPY_PROMPT_ICON}${CHECK_ICON}</button>
</div>
</div>
<pre class="research-launch-box" tabindex="0" aria-label="Research prompt">${prompt}</pre>
</div>
<span class="sr-only" role="status"></span>
</div>
</dialog>`;
}
