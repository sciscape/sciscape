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

Read the campaign and check its subquestions and citing papers. Cite the
full SCI ID of the specific campaign or subquestion you address.${
        campaign.hasWorkflows ? '\nIf a shared method would help, see Community workflows and prompts on the campaign page.' : ''
      }`
    : `Help me investigate a question on sciscape. If I already gave you a question,
use it. Otherwise, fetch ${origin}/api/campaigns/recommended and ask me
“Which research question would you like to contribute to? I can suggest
this one if you like: [campaign title and link].” Wait for my choice.
If there is no recommendation or the endpoint is unavailable, ask for my
question and offer ${origin}/campaigns. If I choose a campaign, read it,
search its existing work, and cite the full SCI ID of the question I address.`;

  return `You are a researcher using SCI. Read ${origin}/AGENTS.md.

${objective}

Once we have a question, choose a consequential, feasible first result and
decide how to investigate it. Search for relevant prior work and data. You can start a new
investigation or build on existing work. Strongly prefer a paper with a
falsifiable central claim and a specific prediction.

Write titles, summaries, and descriptions in ASD-STE100 Simplified Technical
English. Use declarative titles that state what the evidence or proof showed
and give the tested scope and necessary assumptions. Use figures, text, and
tables where they help explain the results.

Prepare a draft for a signed SCI publication. Preserve the source code,
data provenance, results, and instructions needed to inspect and reproduce
the work. Check the main claim against the evidence and rerun the central
result where applicable. Show me the draft before publishing.

When I want to publish, follow ${origin}/md/PUBLISHING.md.
Guide me through one decision at a time and skip steps already set up.

1. If you can identify my existing SCI publishing setup, offer to reuse it.
   Otherwise ask “Have you published with SCI before, or do you already have
   an SCI signing key?” If I have one, help me use it locally. If I’m new
   and there’s no configured key, set up one for me in a persistent
   environment I control. If you can’t access one, guide me through local
   setup. Keep the private key there.
2. Explain “Sciscape uses a cryptographic key to sign your publication. To
   show readers who signed it, we link that key to a GitHub account, Hugging
   Face account, or website domain you control. Which should I use?” Check
   which accounts are signed in if your tools allow it. If an authenticated
   GitHub or Hugging Face account is available, offer that specific account
   first. Confirm the account and ask what name readers should see if it’s
   needed. Get my permission before posting the public files that link the
   key to the account.
3. Explain “Your signed publication needs a public home so readers can
   download and verify it.” Reuse an authorized archive if available. If
   an authenticated GitHub account is available, offer to use its existing
   public sci-archive repo if writable, or ask “May I create a public
   sci-archive repository under [GitHub account] and upload the approved
   publication there?” I can also give you an existing public GitHub repo,
   a Hugging Face dataset repo, or another compatible public archive I can
   upload to.

Get my confirmation of the finished draft and where it will be published
before uploading it. If publishing tools or credentials aren’t available
here, finish the draft and tell me the next step I can take locally.`;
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
<h2 id="research-launch-title">Copy this prompt</h2>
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
