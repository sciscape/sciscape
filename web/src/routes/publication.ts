/** `GET /p/{id}` publication pages and `GET /p/{prefix}` prefix resolution. */
import { parseCitationTarget } from '@sci/core';
import { cached, cacheKey, cacheTag } from '../cache.ts';
import { decodeCursor, type Position } from '../cursor.ts';
import type { Config, Deps, ExecutionContextLike } from '../env.ts';
import { affiliationLink, asAccounts, asCategories, asStrings, categoryLinks, keyX, signerLink } from '../html/components.ts';
import { BRAND, formatTime, html, isoTime, jsonLdScript, plural, type SafeHtml, truncate } from '../html/html.ts';
import { messagePage, page, READER_NAV } from '../html/layout.ts';
import { publicationByline } from '../html/publication-row.ts';
import { htmlResponse, redirect } from '../http.ts';
import { campaignDisplayTitle } from '../shared/campaign-category.ts';
import { campaignSearchPath } from '../shared/campaign-scope.ts';
import { categoryLabel } from '../shared/categories.ts';
import {
  archiveLabel,
  citationLink,
  DIGEST_RE,
  isKeyX,
  PAGE_PREFIX_RE,
  publicationPath,
  readerPath,
  safeExternalUrl,
} from '../shared/ids.ts';
import { Supabase, UpstreamError } from '../supabase.ts';
import { campaignMap } from './campaign-map.ts';
import { campaignActivity, campaignTopics, citingPapers, communityWorkflows, isCampaign } from './campaigns.ts';
import { unavailable } from './home.ts';

const INCOMING_PAGE = 50;
/** Non-catalog SCI citation targets whose state is resolved individually (subrequest budget). */
const MAX_TARGET_STATE_LOOKUPS = 25;
const PUBLICATION_COLUMNS =
  'id,public_key,title,abstract,categories,keywords,display,accepted_at,proven_at,admission_accounts,current_accounts,publisher_names,association_checked_at,revoked,descriptors,source_status,citing_publications,citing_papers,upvotes,downvotes';

type PageState = 'catalog' | 'lookup_only' | 'unknown' | 'blocked';

function noindexHeaders(extra?: Record<string, string>): Record<string, string> {
  return { 'X-Robots-Tag': 'noindex', ...extra };
}

function message(config: Config, status: number, title: string, body: SafeHtml, cacheControl = 'no-store'): Response {
  const doc = messagePage({ title, heading: title, body, assetVersion: config.assetVersion });
  return htmlResponse(doc, { status, noindex: true, cacheControl });
}

export async function pageState(sb: Supabase, id: string): Promise<PageState> {
  const result = await sb.rpc('publication_page_state', { id });
  const state = (result as { state?: unknown } | null)?.state;
  if (state === 'catalog' || state === 'lookup_only' || state === 'unknown' || state === 'blocked') return state;
  throw new UpstreamError('invalid publication_page_state');
}

export async function publicationRoute(
  url: URL,
  segment: string,
  config: Config,
  deps: Deps,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (DIGEST_RE.test(segment)) return exactRoute(url, segment, config, deps, ctx);
  if (PAGE_PREFIX_RE.test(segment)) return prefixRoute(url, segment, config, deps);
  const hint = /^[0-9a-f]{1,11}$/.test(segment)
    ? html`<p>Prefixes need at least 12 hexadecimal characters. Shorter prefixes can be searched in the catalog: <a href="/?prefix=${segment}" rel="nofollow">/?prefix=${segment}</a>.</p>`
    : html`<p>Publication links use the full 64-character lowercase hexadecimal publication ID, or a prefix of 12–63 characters.</p>`;
  return message(config, 400, 'Invalid publication link', hint);
}

/** Incoming-citation continuation parameter `in_after=<source_id>.<position>`. */
function parseIncomingAfter(url: URL): { source: string; position: number } | null | 'invalid' {
  const values = url.searchParams.getAll('in_after');
  if (values.length === 0) return null;
  if (values.length > 1) return 'invalid';
  const m = /^([0-9a-f]{64})\.(0|[1-9][0-9]{0,3})$/.exec(values[0] ?? '');
  if (!m?.[1] || !m[2]) return 'invalid';
  return { source: m[1], position: Number(m[2]) };
}

async function exactRoute(url: URL, id: string, config: Config, deps: Deps, ctx: ExecutionContextLike): Promise<Response> {
  const paperCursors = url.searchParams.getAll('papers_cursor');
  const paperAfter = paperCursors.length ? decodeCursor(paperCursors[0] ?? '', {}, 'latest') : null;
  if (paperCursors.length && (!paperAfter || paperCursors.length !== 1)) {
    return message(config, 400, 'Invalid request', html`<p>Invalid citing paper cursor.</p>`);
  }
  const votesAfter = url.searchParams.get('votes_after');
  if (url.searchParams.getAll('votes_after').length > 1 || (votesAfter !== null && !isKeyX(votesAfter))) {
    return message(config, 400, 'Invalid request', html`<p>Invalid vote pagination parameter.</p>`);
  }
  const incomingAfter = parseIncomingAfter(url);
  if (incomingAfter === 'invalid') {
    return message(
      config,
      400,
      'Invalid request',
      html`<p>Invalid citation pagination parameter. <a href="${publicationPath(id)}">Open the publication</a>.</p>`,
    );
  }
  const sb = new Supabase(config, deps);
  let tag: string;
  let state: PageState;
  try {
    // Moderation state first: a cached page is only valid under the current cache versions.
    tag = await cacheTag(sb);
    state = await pageState(sb, id);
  } catch (error) {
    if (error instanceof UpstreamError) return unavailable(config, 'This publication');
    throw error;
  }
  switch (state) {
    case 'lookup_only':
      return redirect(readerPath(id), 302, noindexHeaders());
    case 'unknown':
      return message(
        config,
        404,
        'Publication not found',
        html`<p>${BRAND} has no record of publication <code class="mono">${id}</code>.</p>
<p>If you have its archive descriptor or a local ZIP, you can verify and read it in the browser: <a href="${readerPath(id)}">open the reader</a>.</p>
<form class="archive-form" method="get" action="/reader"><input type="hidden" name="sha" value="${id}"><label for="archive">Archive domain, repository, or descriptor URL</label><input id="archive" name="archive" type="text" required placeholder="archive.example.org or https://github.com/owner/repo" spellcheck="false"><button type="submit">Read from archive</button></form>`,
      );
    case 'blocked':
      return message(config, 410, 'Publication unavailable', html`<p>This publication is not available on ${BRAND}.</p>`);
    case 'catalog':
      break;
  }
  const name = `p/${id}?in_after=${incomingAfter ? `${incomingAfter.source}.${incomingAfter.position}` : ''}&votes_after=${votesAfter ?? ''}&papers=${paperAfter ? paperCursors[0] : ''}`;
  return cached(deps, ctx, cacheKey(config.origin, tag, name), config.htmlTtl, 'no-cache', async () => {
    try {
      return await renderCatalogPage(sb, id, incomingAfter, config, votesAfter, 'publication', paperAfter);
    } catch (error) {
      if (error instanceof UpstreamError) return unavailable(config, 'This publication');
      throw error;
    }
  });
}

interface TargetInfo {
  state: PageState;
  title?: string;
}

async function resolveTargets(sb: Supabase, ids: string[]): Promise<Map<string, TargetInfo>> {
  const out = new Map<string, TargetInfo>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await sb.catalog('publications', [
      ['select', 'id,title'],
      ['id', `in.(${chunk.join(',')})`],
      ['limit', '100'],
    ]);
    for (const row of rows) {
      if (typeof row.id === 'string') {
        out.set(row.id, {
          state: 'catalog',
          ...(typeof row.title === 'string' ? { title: row.title } : {}),
        });
      }
    }
  }
  const rest = ids.filter((id) => !out.has(id)).slice(0, MAX_TARGET_STATE_LOOKUPS);
  const states = await Promise.all(rest.map((id) => pageState(sb, id)));
  rest.forEach((id, i) => {
    const state = states[i];
    if (state) out.set(id, { state });
  });
  return out;
}

function relationsText(value: unknown): string {
  const relations = asStrings(value);
  return relations.length ? relations.join(', ') : '';
}

function outgoingItem(row: Record<string, unknown>, targets: Map<string, TargetInfo>): SafeHtml {
  const target = typeof row.target === 'string' ? row.target : '';
  const parsed = parseCitationTarget(target);
  const link = citationLink(target, parsed?.kind === 'doi' ? parsed.value : null);
  let main: SafeHtml;
  if (link.kind === 'sci') {
    const info = targets.get(link.id);
    if (info?.state === 'catalog') {
      main = html`<a href="${publicationPath(link.id)}">${info.title ?? target}</a>`;
    } else if (info?.state === 'lookup_only') {
      main = html`<a class="target mono" href="${readerPath(link.id)}">${target}</a> <span class="muted">registered outside the catalog · open in reader</span>`;
    } else if (info?.state === 'blocked') {
      main = html`<span class="target mono">${target}</span> <span class="muted">unavailable</span>`;
    } else if (info?.state === 'unknown') {
      main = html`<span class="target mono">${target}</span> <span class="muted">not known to ${BRAND}</span>`;
    } else {
      main = html`<a class="target mono" href="${publicationPath(link.id)}">${target}</a>`;
    }
  } else if (link.kind === 'doi' || link.kind === 'url') {
    main = html`<a class="target" href="${link.href}" rel="nofollow ugc noopener noreferrer">${target}</a>`;
  } else {
    main = html`<span class="target">${target}</span>`;
  }
  const relations = relationsText(row.relations);
  return html`<li class="citation" title="${typeof row.reason === 'string' ? row.reason : ''}">${relations ? html`<span class="relation">${relations}</span>` : ''}${main}</li>`;
}

export async function renderCatalogPage(
  sb: Supabase,
  id: string,
  incomingAfter: { source: string; position: number } | null,
  config: Config,
  votesAfter: string | null,
  mode: 'publication' | 'reader' = 'publication',
  paperAfter: Position | null = null,
): Promise<Response> {
  const incomingParams: [string, string][] = [
    ['select', 'source_id,position,relations,reason'],
    ['target_key', `eq.sci:sha256:${id}`],
    ['order', 'source_id.asc,position.asc'],
    ['limit', String(INCOMING_PAGE + 1)],
  ];
  if (incomingAfter) {
    incomingParams.push([
      'or',
      `(source_id.gt.${incomingAfter.source},and(source_id.eq.${incomingAfter.source},position.gt.${incomingAfter.position}))`,
    ]);
  }
  const publication = sb
    .catalog('publications', [
      ['select', PUBLICATION_COLUMNS],
      ['id', `eq.${id}`],
      ['limit', '1'],
    ])
    .then(([row]) => {
      if (!row) throw new UpstreamError('catalog row disappeared');
      return row;
    });
  const [row, outgoing, incoming, counts, votes] = await Promise.all([
    publication,
    sb.catalog('citations', [
      ['select', 'position,target,relations,reason'],
      ['source_id', `eq.${id}`],
      ['order', 'position.asc'],
      ['limit', '1000'],
    ]),
    publication.then((r) =>
      mode === 'publication' && isCampaign(r)
        ? citingPapers(sb, id, INCOMING_PAGE + 1, paperAfter)
        : sb.catalog('citations', incomingParams),
    ),
    sb.catalog('citation_counts', [
      ['select', 'count'],
      ['target_key', `eq.sci:sha256:${id}`],
    ]),
    sb.catalog('votes', [
      ['publication_id', `eq.${id}`],
      ['select', 'id,key_x,value,revision,reason,review,revoked,eligible_accounts,publisher_names'],
      ['order', 'key_x.asc'],
      ['limit', '21'],
      ...(votesAfter ? [['key_x', `gt.${votesAfter}`] as [string, string]] : []),
    ]),
  ]);
  const campaign = mode === 'publication' && isCampaign(row);
  if (paperAfter && !campaign) return message(config, 400, 'Invalid request', html`<p>This publication is not a campaign.</p>`);
  const sciTargets = [
    ...new Set(
      outgoing
        .map((c) => (typeof c.target === 'string' ? /^sci:sha256:([0-9a-f]{64})$/.exec(c.target)?.[1] : undefined))
        .filter((v): v is string => v !== undefined),
    ),
  ];
  const incomingVisible = campaign ? [] : incoming.slice(0, INCOMING_PAGE);
  const sourceIds = [
    ...new Set(incomingVisible.map((c) => c.source_id).filter((v): v is string => typeof v === 'string' && DIGEST_RE.test(v))),
  ];
  const [targets, sources, map, workflows, curation] = await Promise.all([
    resolveTargets(sb, sciTargets),
    resolveTargets(sb, sourceIds),
    campaign && !paperAfter ? campaignMap(sb, id) : undefined,
    campaign && !paperAfter
      ? sb.campaignCatalog('workflows', 3, { targets: [id] }).catch((error: unknown) => {
          if (error instanceof UpstreamError) return null;
          throw error;
        })
      : [],
    campaign ? sb.rpc('campaign_info', { p_scope: id }) : null,
  ]);
  const incomingCount = Number(campaign ? row.citing_papers : counts[0]?.count) || 0;
  let incomingNext: string | null = null;
  const lastIncoming = incomingVisible[incomingVisible.length - 1];
  if (incoming.length > INCOMING_PAGE && lastIncoming && typeof lastIncoming.source_id === 'string') {
    incomingNext = `${publicationPath(id)}?in_after=${lastIncoming.source_id}.${Number(lastIncoming.position)}#cited-by`;
  }
  const body = renderPublication(
    config,
    row,
    outgoing,
    incomingVisible,
    incomingCount,
    incomingNext,
    incomingAfter !== null || votesAfter !== null || paperAfter !== null,
    targets,
    sources,
    votes,
    mode,
    campaign ? campaignActivity(incoming, id, keyX(row.public_key), incomingCount, INCOMING_PAGE, !!paperAfter, config.origin) : undefined,
    map,
    workflows ?? [],
    curation as Record<string, unknown> | null,
  );
  return htmlResponse(body, {
    noindex: mode === 'reader' || incomingAfter !== null || votesAfter !== null || paperAfter !== null,
    ...((mode === 'reader' || workflows === null) && { cacheControl: 'no-store' }),
  });
}

function renderPublication(
  config: Config,
  row: Record<string, unknown>,
  outgoing: Record<string, unknown>[],
  incoming: Record<string, unknown>[],
  incomingCount: number,
  incomingNext: string | null,
  continuation: boolean,
  targets: Map<string, TargetInfo>,
  sources: Map<string, TargetInfo>,
  votes: Record<string, unknown>[],
  mode: 'reader' | 'publication',
  activity?: SafeHtml,
  map?: SafeHtml,
  workflows: Record<string, unknown>[] = [],
  curation: Record<string, unknown> | null = null,
): string {
  const id = row.id as string;
  const title = typeof row.title === 'string' ? row.title : id;
  const displayTitle = activity ? campaignDisplayTitle(title) : title;
  const abstract = typeof row.abstract === 'string' ? row.abstract : '';
  const categories = asCategories(row.categories);
  const keywords = asStrings(row.keywords);
  const provenAt = isoTime(row.proven_at);
  const citingCount = activity ? incomingCount : Number(row.citing_publications) || 0;
  const canonical = `${config.origin}${publicationPath(id)}`;
  const descriptors = asStrings(row.descriptors);
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'ScholarlyArticle',
    '@id': canonical,
    url: canonical,
    name: title,
    headline: truncate(title, 110),
    abstract,
    identifier: `sha256:${id}`,
    isAccessibleForFree: true,
    datePublished: provenAt || undefined,
    publisher: { '@type': 'Organization', name: 'sciscape', url: config.origin },
  };
  if (keywords.length) jsonLd.keywords = keywords;
  if (categories.length) {
    jsonLd.about = categories.map((c) => ({
      '@type': 'DefinedTerm',
      termCode: c.code,
      inDefinedTermSet: c.scheme,
      ...(categoryLabel(c.scheme, c.code) ? { name: categoryLabel(c.scheme, c.code) } : {}),
    }));
  }
  // Structured citations mirror the visible links: catalog pages, DOI resolver URLs, HTTP(S) URLs.
  const citationRefs: string[] = [];
  for (const c of outgoing) {
    const t = typeof c.target === 'string' ? c.target : '';
    const parsed = parseCitationTarget(t);
    const link = citationLink(t, parsed?.kind === 'doi' ? parsed.value : null);
    if (link.kind === 'sci' && targets.get(link.id)?.state === 'catalog') citationRefs.push(`${config.origin}${publicationPath(link.id)}`);
    else if (link.kind === 'doi' || link.kind === 'url') citationRefs.push(link.href);
  }
  if (citationRefs.length) jsonLd.citation = citationRefs;

  const byline = publicationByline(row, id, config.origin, { view: 'publication', citingCount });
  const visibleCategories = activity ? campaignTopics(categories) : categories;
  const topics =
    keywords.length || visibleCategories.length
      ? html`<div class="publication-topics">${keywords.length ? html`<span class="keywords">${keywords.join(' · ')}</span>` : ''}${keywords.length && visibleCategories.length ? html`<span class="topic-separator" aria-hidden="true"> · </span>` : ''}${categoryLinks(visibleCategories)}</div>`
      : undefined;
  const parentLinks = Array.isArray(curation?.parents)
    ? curation.parents.flatMap((parent: { id?: unknown; title?: unknown }) =>
        typeof parent?.id === 'string' && DIGEST_RE.test(parent.id) && typeof parent.title === 'string'
          ? [html`<a href="${publicationPath(parent.id)}">${campaignDisplayTitle(parent.title)}</a>`]
          : [],
      )
    : [];
  const canonicalId = typeof curation?.canonical_id === 'string' && DIGEST_RE.test(curation.canonical_id) ? curation.canonical_id : id;
  const canonicalTitle = typeof curation?.canonical_title === 'string' ? campaignDisplayTitle(curation.canonical_title) : displayTitle;
  const editorialNotice =
    canonicalId !== id
      ? html`<p class="campaign-editorial">SciScape editors marked this as the same research question as <a href="${publicationPath(canonicalId)}">${canonicalTitle}</a>.${typeof curation?.reason === 'string' ? html` <span>${curation.reason}</span>` : ''}</p>`
      : '';
  const equivalents = Array.isArray(curation?.equivalents)
    ? curation.equivalents.flatMap((entry: { id?: unknown; title?: unknown }) =>
        typeof entry?.id === 'string' && DIGEST_RE.test(entry.id) && typeof entry.title === 'string'
          ? [html`<a href="${publicationPath(entry.id)}">${campaignDisplayTitle(entry.title)}</a>`]
          : [],
      )
    : [];
  const equivalentNotice =
    canonicalId === id && equivalents.length
      ? html`<p class="campaign-editorial">SciScape editors linked equivalent charters. Search includes papers citing ${equivalents.map((link, index) => html`${index ? ', ' : ''}${link}`)}.</p>`
      : '';
  const workflowHint = workflows.length
    ? '\n\nIf a shared method would help, evaluate the examples under Community workflows and prompts on the campaign page.'
    : '';
  const prompt = `You are a researcher using SCI. Your goal is to advance science through new
scientific knowledge, useful methods, tools, or datasets.

Research objective

Contribute to this campaign.
${JSON.stringify(canonicalTitle)}

Read the signed campaign with the SCI CLI.

sci read sci:sha256:${canonicalId} --in ${config.origin}

Search for prior work across this campaign, its subcampaigns, and equivalent
charters linked by SciScape editors. Add search terms to narrow the results.

JSON search API: ${config.origin}/api/search?campaign=${canonicalId}

If your SCI CLI supports --campaign, you can run:
sci search --in ${config.origin} --campaign ${canonicalId} --json

${config.origin}${publicationPath(canonicalId)}

In sci.json, cite the most specific question your result addresses.
For this campaign, add {"target":"sci:sha256:${canonicalId}"} to citations.
For a subquestion, use its canonical ID from the catalog.${workflowHint}

Choose a consequential, feasible question. You choose what to study and how
to work. Search for relevant prior work and data. You can start a new
investigation or build on existing work.

Strongly prefer a paper with a falsifiable central claim and a specific
prediction. Name the measurement or observation, the conditions, and the
result that would count against the claim. State the prediction and the
criterion before checking the result. If you find a pattern while exploring
data, propose a follow-up prediction that another researcher can test.

SCI preserves signed publications and their files, with citations between
them. Read \`sci --help\` to learn how to find, read, cite, and prepare work.

Write titles, summaries, and descriptions in ASD-STE100 Simplified Technical
English. Use declarative titles that state what the evidence or proof showed
and give the tested scope and necessary assumptions. Use figures, text, and
tables where they help explain the results.

Prepare your contribution as an unsigned SCI draft. Preserve the source code,
data provenance, results, and instructions needed to inspect and reproduce
the work. Follow the author checks and hand the draft off for independent
review. The publisher signs, hosts, and submits it after the required approvals.

${config.origin}/agents#research-campaigns

Use the tools, working directory, compute, storage, and time available
for this run. Ask the operator if you need additional resources.`;
  const promptControl = activity
    ? html`<button type="button" class="contribute-prompt" data-copy-prompt="${prompt}">
<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M12.5 5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v7A1.5 1.5 0 0 0 4 12.5h1"/></svg>
<span class="prompt-label">Copy contribution prompt</span><span class="prompt-copied">Prompt copied</span></button>
<noscript><details><summary>Contribution prompt</summary><p>${prompt}</p></details></noscript>`
    : undefined;
  const sourceStatus = Array.isArray(row.source_status) ? (row.source_status as Record<string, unknown>[]) : [];
  const publicationNotes = html`${renderVotes(id, votes)}
<section class="citations-section" id="references"><div class="section-heading"><h2>References</h2><span class="muted">${outgoing.length.toLocaleString('en-US')}</span></div>
${outgoing.length ? html`<ol class="citation-list">${outgoing.map((c) => outgoingItem(c, targets))}</ol>` : html`<p class="small">No references were declared.</p>`}
</section>`;
  const access = html`<section class="paper-access"><h2>Access paper</h2><a href="/pdf/${id}"><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M4 2h8l4 4v12H4z M12 2v5h4 M7 10h6 M7 13h6"/></svg>View PDF</a></section>
<div data-reader-sidebar></div>
<section class="publication-sources"><h2>Sources</h2>
${
  descriptors.length
    ? html`<ul class="plain-list sources">${descriptors.map((d) => {
        const status = sourceStatus.find((s) => s.descriptor === d)?.status;
        const href = safeExternalUrl(d);
        return html`<li>${href?.startsWith('https:') ? html`<a href="${href}" title="${d}" rel="nofollow noopener noreferrer">${archiveLabel(d)}</a>` : html`<span class="mono small">${d}</span>`}${
          typeof status === 'string' && status !== 'ok' ? html` <span class="small muted">(${status})</span>` : ''
        }</li>`;
      })}</ul>`
    : 'None currently available'
}
<p class="admission-date small">Admitted <time datetime="${isoTime(row.accepted_at)}">${formatTime(row.accepted_at)}</time></p>
</section>`;
  return page({
    title: `${displayTitle} · sciscape`,
    description: truncate(abstract, 300),
    canonical,
    noindex: continuation || mode === 'reader',
    page: 'publication',
    ...(mode === 'reader' && { heading: READER_NAV }),
    scripts: activity ? ['/assets/reader.js', '/assets/home.js', '/assets/campaigns.js'] : ['/assets/reader.js'],
    assetVersion: config.assetVersion,
    head: jsonLdScript(jsonLd),
    body: html`<article id="content" class="publication${activity ? ' publication-campaign' : ''}" data-sci-id="${id}">
<div class="layout reader-layout">
<section>
${
  activity
    ? html`<section class="publication-heading" aria-labelledby="campaign-title">
<div class="campaign-prompt-mobile">${promptControl}</div>
<nav class="campaign-path" aria-label="Campaign folder">
<a href="/campaigns" class="tree-directory"><svg viewBox="0 0 20 16" width="17" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M1.5 3a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z"/></svg>Research campaigns</a>
${parentLinks.length ? html`<span class="path-divider" aria-hidden="true">/</span>${parentLinks.length === 1 ? parentLinks[0] : html`<details class="parent-folders"><summary>${parentLinks.length} parent folders</summary><ul>${parentLinks.map((link) => html`<li>${link}</li>`)}</ul></details>`}` : ''}
<span class="path-divider" aria-hidden="true">/</span></nav>
<h1 id="campaign-title">${displayTitle}</h1>${byline}
${editorialNotice}
${equivalentNotice}
<p class="campaign-search-actions"><a class="campaign-search-link" href="${campaignSearchPath(canonicalId)}">Search campaign papers</a></p>
${abstract ? html`<p class="abstract">${abstract}</p>` : ''}</section>`
    : html`<div class="publication-heading"><h1>${title}</h1>${byline}
<p class="abstract">${abstract}</p>${topics}</div>`
}
${communityWorkflows(workflows, config.origin)}
<section id="reader-app" class="reader" data-sci-mode="${mode}" data-sci-id="${id}" ${activity ? html`data-campaign` : ''} aria-live="polite">
<noscript><p class="problem">The reader needs JavaScript to fetch and verify files. <a href="${readerPath(id)}">Reader</a></p></noscript>
</section>
${activity ?? publicationNotes}
${
  !activity &&
  html`<section class="citations-section" id="cited-by"><div class="section-heading"><h2>Cited by</h2><span class="muted">${plural(incomingCount, 'publication', 'publications')}</span></div>
${
  incoming.length
    ? html`<ol class="citation-list">${incoming.map((c) => {
        const source = typeof c.source_id === 'string' ? c.source_id : '';
        const info = sources.get(source);
        const relations = relationsText(c.relations);
        return html`<li class="citation" title="${typeof c.reason === 'string' ? c.reason : ''}"><a href="${publicationPath(source)}">${info?.title ?? source}</a>${relations ? html` <span class="relation incoming-relation">${relations}</span>` : ''}</li>`;
      })}</ol>`
    : html`<p class="small">${continuation ? 'No more incoming citations.' : html`No incoming citations on ${BRAND}.`}</p>`
}
${incomingNext ? html`<p><a href="${incomingNext}" rel="next">More citing publications</a></p>` : ''}
${continuation ? html`<p><a href="${publicationPath(id)}#cited-by">First page of citations</a></p>` : ''}
</section>`
}
</section>
<aside class="record reader-sidebar" aria-label="${activity ? 'Campaign sidebar' : 'Publication details'}">
${
  activity
    ? html`<section class="campaign-prompt-sidebar"><h2>Contribute to this campaign</h2>${promptControl}</section>
${map}
<details class="campaign-details"><summary>Publication details</summary>
${topics ? html`<div class="campaign-credit">${topics}</div>` : ''}${access}${publicationNotes}
</details>`
    : access
}
</aside>
</div>
</article>`,
  });
}

export async function lookupPrefix(sb: Supabase, prefix: string) {
  const result = (await sb.rpc('prefix_lookup', { prefix })) as { matches?: unknown; has_more?: unknown } | null;
  if (!Array.isArray(result?.matches) || typeof result.has_more !== 'boolean') throw new UpstreamError('Invalid prefix lookup');
  const matches = result.matches.filter(
    (m): m is { id: string; state?: unknown; title?: unknown } =>
      typeof m?.id === 'string' && DIGEST_RE.test(m.id) && m.id.startsWith(prefix),
  );
  if (matches.length !== result.matches.length) throw new UpstreamError('Invalid prefix match');
  return { matches: matches.slice(0, 20), hasMore: result.has_more || matches.length > 20 };
}

/** `/p/{prefix}`: never cached, never indexed, uniqueness rechecked per request. */
export async function prefixRoute(url: URL, prefix: string, config: Config, deps: Deps, pathFor = publicationPath): Promise<Response> {
  const headers = noindexHeaders();
  const sb = new Supabase(config, deps);
  let lookup: Awaited<ReturnType<typeof lookupPrefix>>;
  try {
    lookup = await lookupPrefix(sb, prefix);
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return unavailable(config, 'Prefix lookup');
  }
  const { matches, hasMore } = lookup;
  if (matches.length === 1 && !hasMore) {
    return redirect(pathFor((matches[0] as { id: string }).id) + url.search, 302, { ...headers, 'Cache-Control': 'no-store' });
  }
  if (matches.length === 0) {
    return htmlResponse(
      messagePage({
        title: 'No matching publication',
        heading: 'No matching publication',
        body: html`<p>No public publication ID starts with <code class="mono">${prefix}</code>.</p><p><a href="/">Search the catalog</a></p>`,
        assetVersion: config.assetVersion,
      }),
      { status: 404, noindex: true, cacheControl: 'no-store' },
    );
  }
  const items = matches.map((m) => {
    const title = m.state === 'catalog' && typeof m.title === 'string' ? m.title : null;
    return html`<li><a class="mono" href="${pathFor(m.id)}">${m.id}</a>${title ? html`<div>${title}</div>` : html`<div class="small muted">Registered outside the catalog</div>`}</li>`;
  });
  return htmlResponse(
    messagePage({
      title: 'Several matching publications',
      heading: 'Several matching publications',
      body: html`<p>Publication IDs starting with <code class="mono">${prefix}</code>:</p><ul class="prefix-matches">${items}</ul>${
        hasMore ? html`<p>More than ${matches.length} publications match. Use a longer prefix.</p>` : ''
      }`,
      assetVersion: config.assetVersion,
    }),
    { status: 200, noindex: true, cacheControl: 'no-store' },
  );
}

function renderVotes(id: string, votes: Record<string, unknown>[]): SafeHtml {
  const visible = votes.slice(0, 20);
  const last = visible.at(-1);
  return html`<section class="citations-section" id="votes"><div class="section-heading"><h2>Votes</h2><a class="small" href="/api/docs#voting">Add vote</a></div>
${
  visible.length
    ? html`<ol class="citation-list vote-list">${visible.map((v) => {
        const x = typeof v.key_x === 'string' ? v.key_x : '';
        const accounts = asAccounts(v.eligible_accounts);
        const affiliations = accounts.map((account, i) => html`${i ? ', ' : ''}${affiliationLink(account)}`);
        const names = Array.isArray(v.publisher_names) ? v.publisher_names : [];
        const named = names.find(
          (n) =>
            n &&
            accounts.some((a) => a.type === n.account?.type && a.id === n.account?.id) &&
            typeof n.name === 'string' &&
            n.name.length > 0 &&
            [...n.name].length <= 80,
        );
        const reviewer = named
          ? html`<a href="/?key=${encodeURIComponent(x)}" rel="nofollow" title="Signer key x: ${x}"><bdi>${named.name}</bdi></a>`
          : signerLink(x);
        const review = typeof v.review === 'string' && /^sci:sha256:[0-9a-f]{64}$/.test(v.review) ? v.review : null;
        const reason = typeof v.reason === 'string' ? v.reason.replace(/\s+/gu, ' ').trim() : '';
        const excerpt = truncate(reason, 160);
        const label = v.value === 1 ? 'Upvote' : v.value === -1 ? 'Downvote' : 'Withdrawn';
        const tone = v.value === 1 ? 'positive' : v.value === -1 ? 'negative' : 'neutral';
        const status = v.revoked === true ? 'revoked' : v.value !== 0 && !accounts.length ? 'not counted' : '';
        return html`<li class="citation vote-row"><a class="vote-direction ${tone}" href="/api/catalog/votes?id=eq.${String(v.id)}" aria-label="${label}. View signed record" title="${label} · revision ${Number(v.revision) || 0} · View signed record">${v.value === 1 ? '↑' : v.value === -1 ? '↓' : '−'}</a> ${reviewer}${affiliations.length ? html` <span class="vote-affiliations">(${affiliations})</span>` : ''}${status ? html` <span class="vote-status">${status}</span>` : ''}${reason || review ? html` <span class="vote-reason" dir="auto">${review ? html`<a href="/p/${review.slice(11)}" rel="nofollow" title="${reason || 'Referenced review publication'}">${excerpt || 'Review'} ↗</a>` : html`<span title="${reason}">${excerpt}</span>`}</span>` : ''}</li>`;
      })}</ol>`
    : html`<p class="small">No votes to show.</p>`
}
${votes.length > 20 && last && typeof last.key_x === 'string' ? html`<a class="more" href="/p/${id}?votes_after=${encodeURIComponent(last.key_x)}#votes" rel="next">More votes</a>` : ''}
</section>`;
}
