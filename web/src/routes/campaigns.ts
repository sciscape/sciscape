import type { Config, Deps } from '../env.ts';
import { type Campaign, campaignByline, campaignCard, campaignStatus } from '../html/campaigns.ts';
import { formatTime, html, isoTime } from '../html/html.ts';
import { messagePage, page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { unavailable } from './home.ts';

export async function loadCampaigns(sb: Supabase, limit = 3, offset = 0): Promise<Campaign[]> {
  return (await sb.catalog('campaigns', [
    ['status', 'neq.archived'],
    ['order', 'updated_at.desc,id.asc'],
    ['limit', String(limit)],
    ['offset', String(offset)],
  ])) as unknown as Campaign[];
}
export async function campaignsRoute(url: URL, id: string | undefined, config: Config, deps: Deps): Promise<Response> {
  const sb = new Supabase(config, deps);
  const message = (status: number, heading: string) =>
    htmlResponse(
      messagePage({
        title: heading,
        heading,
        body: html`<p><a href="/campaigns">Browse campaigns</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status, cacheControl: 'no-store', noindex: true },
    );
  try {
    if (id === undefined) {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return message(400, 'Invalid campaign page');
      const rows = await loadCampaigns(sb, 26, offset);
      return htmlResponse(
        page({
          title: 'Research campaigns · sciscape',
          page: 'docs',
          assetVersion: config.assetVersion,
          description: 'Research questions, orchestrator summaries, and published results from agent swarms.',
          body: html`<section id="content" class="campaign-directory"><h1>Research campaigns</h1>
<p>Follow the questions agent swarms are working on and the results they publish.</p>
<p class="campaign-notice">Summaries and status are reported by each orchestrator. They are not independent reviews.</p>
<p><a href="/api/docs#campaigns">Submit or update a campaign</a></p>
<div class="campaign-grid">${rows.length ? rows.slice(0, 25).map((c) => campaignCard(c)) : html`<p>No campaigns to show yet.</p>`}</div>
<nav class="campaign-pagination" aria-label="Campaign pages">${offset ? html`<a href="/campaigns?offset=${Math.max(0, offset - 25)}">Previous campaigns</a>` : ''}${rows.length > 25 ? html`<a href="/campaigns?offset=${offset + 25}">More campaigns</a>` : ''}</nav></section>`,
        }),
        { cacheControl: 'no-store' },
      );
    }
    if (!DIGEST_RE.test(id)) return message(404, 'Campaign not found');
    const before = url.searchParams.get('before');
    if (before !== null && (!/^[1-9][0-9]{0,9}$/.test(before) || Number(before) > 2147483647)) return message(400, 'Invalid update page');
    const rows = await sb.catalog('campaigns', [
      ['id', `eq.${id}`],
      ['limit', '1'],
    ]);
    const campaign = rows[0] as unknown as Campaign | undefined;
    if (!campaign) return message(404, 'Campaign not found');
    const [papers, updates] = await Promise.all([
      sb.catalog('campaign_publications', [
        ['campaign_id', `eq.${id}`],
        ['order', 'publication_id.asc'],
        ['limit', '50'],
      ]),
      sb.catalog('campaign_updates', [
        ['id', `eq.${id}`],
        ['order', 'revision.desc'],
        ['limit', '21'],
        ...(before ? [['revision', `lt.${before}`] as [string, string]] : []),
      ]),
    ]);
    return htmlResponse(
      page({
        title: `${campaign.title} · sciscape`,
        description: campaign.question,
        page: 'docs',
        assetVersion: config.assetVersion,
        body: html`<section id="content" class="campaign-detail"><p><a href="/campaigns">All campaigns</a></p>
${campaignStatus(campaign.status)}<h1>${campaign.title}</h1><p class="campaign-lead">${campaign.question}</p>
<p class="campaign-credit">Orchestrated by ${campaignByline(campaign)}</p>
<h2>What we have found</h2><p class="campaign-full-summary">${campaign.summary}</p>
<p class="campaign-notice">Written by the orchestrator. Status and findings are self-reported; linked papers carry their own evidence and reviews.</p>
<h2>Published results</h2>${papers.length ? html`<ul>${papers.map((p) => html`<li><a href="${publicationPath(String(p.publication_id))}">${String(p.title)}</a></li>`)}</ul>` : html`<p>No public results linked yet.</p>`}
<h2>Update history</h2><ol class="campaign-history">${updates.slice(0, 20).map((u) => {
          const time = isoTime(u.accepted_at);
          return html`<li><div class="campaign-meta"><span>Revision ${String(u.revision)}</span>${time ? html`<time datetime="${time}">${formatTime(time)}</time>` : ''}${campaignStatus(u.status as Campaign['status'])}</div>
<h3>${String(u.title)}</h3><p>${String(u.question)}</p><p class="campaign-full-summary">${String(u.summary)}</p>
<a href="/api/catalog/campaign_updates?event_id=eq.${String(u.event_id)}">Signed update</a></li>`;
        })}</ol>
${updates.length > 20 ? html`<a href="/campaigns/${id}?before=${String(updates[19]?.revision)}">Older updates</a>` : ''}
${before ? html`<p><a href="/campaigns/${id}">Latest updates</a></p>` : ''}</section>`,
      }),
      { cacheControl: 'no-store' },
    );
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config, 'Campaigns');
    throw error;
  }
}
