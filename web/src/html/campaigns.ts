/** Campaign summaries and trees are authored by their orchestrator. */

import { type CampaignTree, campaignTree } from './campaign-tree.ts';
import { formatTime, html, isoTime, type SafeHtml } from './html.ts';

export interface Campaign {
  id: string;
  title: string;
  question: string;
  summary: string;
  main_result?: string | null;
  tree?: CampaignTree | null;
  publication_ids?: string[];
  status: 'active' | 'paused' | 'completed' | 'archived';
  key_x: string;
  revision: number;
  updated_at: string;
  publication_count: number;
  account: { type: string; id: string };
  publisher_name: string | null;
}
export const CAMPAIGN_STATUSES = { active: 'Active', paused: 'Paused', completed: 'Completed', archived: 'Archived' };
export function campaignByline(c: Campaign): SafeHtml {
  return html`<span>${c.publisher_name || c.account.id}</span><span class="campaign-account">${c.account.type}: ${c.account.id}</span>`;
}
export function campaignStatus(status: Campaign['status']): SafeHtml {
  return html`<span class="campaign-status campaign-status-${status}">${CAMPAIGN_STATUSES[status]}</span>`;
}
export function campaignTakeaway(c: Campaign): string {
  return c.main_result || c.summary;
}
export function campaignMap(c: Campaign, paperTitles: ReadonlyMap<string, string> = new Map()): SafeHtml {
  const time = isoTime(c.updated_at);
  return html`<article id="campaign-${c.id}" class="mission-map" aria-label="${c.title}">
<div class="mission-map-heading"><div><h2><a href="/campaigns/${c.id}">${c.title}</a></h2></div>${campaignStatus(c.status)}</div>
<p class="mission-question">${c.question}</p>
<p class="mission-takeaway"><span>Main takeaway</span> ${campaignTakeaway(c)}</p>
<div class="map-attribution"><span>${c.publisher_name || c.account.id} · Orchestrator-authored</span>${time ? html`<time datetime="${time}">Updated ${formatTime(time)}</time>` : ''}</div>
${campaignTree(c.tree, c.publication_ids, paperTitles)}
<a class="mission-open" href="/campaigns/${c.id}">Results and update history</a>
</article>`;
}
export function campaignSidebar(campaigns: Campaign[] | null): SafeHtml {
  return html`<section class="campaign-panel" aria-label="Existing campaigns">
<div class="campaign-panel-heading"><h2>Existing campaigns</h2><a href="/campaigns">View all</a></div>
<p class="campaign-intro">Orchestrator takeaways</p>
${
  campaigns === null
    ? html`<p>Campaign updates are temporarily unavailable.</p>`
    : campaigns.length
      ? html`<ul class="campaign-mini-tree">${campaigns.map((c) => html`<li><h3><a href="/campaigns/${c.id}" title="${c.publisher_name || c.account.id} · ${CAMPAIGN_STATUSES[c.status]}">${c.title}</a></h3><p>${campaignTakeaway(c)}</p></li>`)}</ul>`
      : html`<p>No campaigns have been submitted yet.</p>`
}
<a class="campaign-submit" href="/api/docs#campaigns">Submit a campaign</a></section>`;
}

export function campaignContents(entries: readonly { href: string; label: string }[]): SafeHtml {
  return html`<aside class="campaign-contents"><nav aria-label="Contents"><h2>Contents</h2><ul>${entries.map((entry) => html`<li><a href="${entry.href}">${entry.label}</a></li>`)}</ul></nav></aside>`;
}
