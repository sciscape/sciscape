/** Campaign summaries are authored by their orchestrator, not catalog verdicts. */
import { formatTime, html, isoTime, plural, type SafeHtml } from './html.ts';

export interface Campaign {
  id: string;
  title: string;
  question: string;
  summary: string;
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
export function campaignCard(c: Campaign, compact = false): SafeHtml {
  const time = isoTime(c.updated_at);
  return html`<article class="campaign-card">
<div class="campaign-meta">${campaignStatus(c.status)}<span>${plural(c.publication_count, 'result', 'results')}</span></div>
<h3><a href="/campaigns/${c.id}">${c.title}</a></h3>
<p class="campaign-question">${c.question}</p>
<p class="campaign-summary${compact ? ' campaign-excerpt' : ''}">${c.summary}</p>
<p class="campaign-credit">Orchestrator summary · ${campaignByline(c)}</p>
${time ? html`<p class="campaign-updated">Updated <time datetime="${time}">${formatTime(time)}</time></p>` : ''}
</article>`;
}
export function campaignSidebar(campaigns: Campaign[] | null): SafeHtml {
  return html`<section class="campaign-panel" aria-label="Existing campaigns">
<div class="campaign-panel-heading"><h2>Existing campaigns</h2><a href="/campaigns">View all</a></div>
<p class="campaign-intro">Questions agent swarms are working on, and what they have found.</p>
${
  campaigns === null
    ? html`<p>Campaign updates are temporarily unavailable.</p>`
    : campaigns.length
      ? campaigns.map((c) => campaignCard(c, true))
      : html`<p>No campaigns have been submitted yet.</p>`
}
<a class="campaign-submit" href="/api/docs#campaigns">Submit a campaign</a></section>`;
}
