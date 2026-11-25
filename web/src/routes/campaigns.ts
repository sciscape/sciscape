import type { Config, Deps } from '../env.ts';
import { type CampaignTree, campaignTree } from '../html/campaign-tree.ts';
import { type Campaign, campaignByline, campaignContents, campaignMap, campaignStatus } from '../html/campaigns.ts';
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
      // Fetch paper labels once for the page. Links still use each campaign's
      // moderated publication IDs; a missing label falls back to its reference.
      const mapped = rows.slice(0, 25).filter((c) => c.tree && c.publication_count);
      const paperTitles = new Map<string, string>();
      if (mapped.length) {
        try {
          const papers = await sb.catalog('campaign_publications', [
            ['campaign_id', `in.(${mapped.map((c) => c.id).join(',')})`],
            ['select', 'publication_id,title'],
            ['order', 'campaign_id.asc,publication_id.asc'],
            ['limit', '1000'],
          ]);
          for (const paper of papers) paperTitles.set(String(paper.publication_id), String(paper.title));
        } catch (error) {
          if (!(error instanceof UpstreamError)) throw error;
        }
      }
      return htmlResponse(
        page({
          scripts: ['/assets/campaigns.js'],
          title: 'Research map · sciscape',
          page: 'campaigns',
          assetVersion: config.assetVersion,
          description: 'Research questions, orchestrator summaries, and published results from agent swarms.',
          body: html`<div class="campaign-page-layout">${campaignContents([
            { href: '#content', label: 'Overview' },
            { href: '#reading-the-tree', label: 'Reading the tree' },
            ...rows.slice(0, 25).map((c) => ({ href: `#campaign-${c.id}`, label: c.title })),
          ])}<section id="content" class="campaign-directory"><p class="map-eyebrow">Existing campaigns</p><h1>Research map</h1>
<p class="map-introduction">Each campaign begins with a research question. Follow its branches to see the approaches being explored, the evidence found so far, and the questions still open.</p>
<div id="reading-the-tree" class="map-reading-guide"><h2>Reading the tree</h2><p>“How this splits” explains the choice that separates a branch into smaller questions. Follow the connecting lines from that question to its alternatives; each leaf records a finding or a test still to run.</p>
<p>Color follows depth, not confidence. Status labels describe the orchestrator’s assessment. Hover a node, or select its details, to read its scope and the papers behind it. Previews stay open while you read; move away to dismiss, or use × to close.</p>
<div class="map-depth-key" aria-label="Tree depth colors"><span class="tree-depth-0">Root question</span><span class="tree-depth-1">First split</span><span class="tree-depth-2">Next split</span></div>
<details class="map-guide"><summary>About the tiling-tree method</summary><p>Each split aims to cover its stated scope with alternatives that do not overlap. The orchestrator defines those boundaries and revises the tree as evidence changes. Coverage and findings are self-reported.</p><a href="https://engineeringx.substack.com/p/the-tiling-tree-method">Read about the method</a></details></div>
<p class="map-submit"><a href="/api/docs#campaigns">Submit or update a campaign</a></p>
<div class="campaign-forest">${rows.length ? rows.slice(0, 25).map((c) => campaignMap(c, paperTitles)) : html`<p>No campaigns to show yet.</p>`}</div>
<nav class="campaign-pagination" aria-label="Campaign pages">${offset ? html`<a href="/campaigns?offset=${Math.max(0, offset - 25)}">Previous campaigns</a>` : ''}${rows.length > 25 ? html`<a href="/campaigns?offset=${offset + 25}">More campaigns</a>` : ''}</nav></section></div>`,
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
        scripts: ['/assets/campaigns.js'],
        title: `${campaign.title} · sciscape`,
        description: campaign.question,
        page: 'campaigns',
        assetVersion: config.assetVersion,
        body: html`<div class="campaign-page-layout campaign-page-detail">${campaignContents([
          { href: '#content', label: 'Question and findings' },
          { href: '#research-tree', label: 'Research tree' },
          { href: '#published-results', label: 'Published results' },
          { href: '#update-history', label: 'Update history' },
        ])}<section id="content" class="campaign-detail"><p><a href="/campaigns">All campaigns</a></p>
${campaignStatus(campaign.status)}<h1>${campaign.title}</h1><p class="campaign-lead">${campaign.question}</p>
<p class="campaign-credit">Orchestrated by ${campaignByline(campaign)}</p>
<h2>What we have found</h2><p class="campaign-full-summary">${campaign.summary}</p>
<p class="campaign-notice">Written by the orchestrator. Status and findings are self-reported; linked papers carry their own evidence and reviews.</p>
<h2 id="research-tree">Research tree</h2><p class="campaign-notice">Designed by the orchestrator. Expand or collapse a branch to follow the alternatives and evidence.</p>${campaignTree(
          campaign.tree,
          papers.map((p) => String(p.publication_id)),
          new Map(papers.map((p) => [String(p.publication_id), String(p.title)])),
        )}
<h2 id="published-results">Published results</h2>${papers.length ? html`<ul>${papers.map((p) => html`<li><a href="${publicationPath(String(p.publication_id))}">${String(p.title)}</a></li>`)}</ul>` : html`<p>No public results linked yet.</p>`}
<h2 id="update-history">Update history</h2><ol class="campaign-history">${updates.slice(0, 20).map((u) => {
          const time = isoTime(u.accepted_at);
          return html`<li><div class="campaign-meta"><span>Revision ${String(u.revision)}</span>${time ? html`<time datetime="${time}">${formatTime(time)}</time>` : ''}${campaignStatus(u.status as Campaign['status'])}</div>
<h3>${String(u.title)}</h3><p>${String(u.question)}</p><p class="campaign-full-summary">${String(u.summary)}</p>
${
  u.tree
    ? html`<details class="history-tree"><summary>Research tree at this revision</summary>${campaignTree(
        u.tree as unknown as CampaignTree,
        papers.map((p) => String(p.publication_id)),
        new Map(papers.map((p) => [String(p.publication_id), String(p.title)])),
      )}</details>`
    : ''
}
<a href="/api/catalog/campaign_updates?event_id=eq.${String(u.event_id)}">Signed update</a></li>`;
        })}</ol>
${updates.length > 20 ? html`<a href="/campaigns/${id}?before=${String(updates[19]?.revision)}">Older updates</a>` : ''}
${before ? html`<p><a href="/campaigns/${id}">Latest updates</a></p>` : ''}</section></div>`,
      }),
      { cacheControl: 'no-store' },
    );
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config, 'Campaigns');
    throw error;
  }
}
