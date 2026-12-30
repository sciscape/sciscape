import { dateRange, type Filters, homeSearch, normalizeTag, type Sort } from '../cursor.ts';
import { checkArchiveUrl, DIGEST_RE, firstPreviewImage, publicationPath } from '../shared/ids.ts';
import {
  accountBadges,
  accountStatuses,
  asAccounts,
  asCategories,
  asStrings,
  CHECK_ICON,
  categoryLinks,
  FLAG_ICON,
  keyX,
  LINK_ICON,
  QUOTE_ICON,
  signerLink,
  voteScore,
} from './components.ts';
import { formatTime, html, isoTime, join, plural, type SafeHtml, safeJson } from './html.ts';

const META_SEPARATOR = html`<span class="meta-separator" aria-hidden="true">·</span>`;

function excerptSafeAbstract(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function keywordList(links: SafeHtml[]): SafeHtml {
  if (!links.length) return html``;
  const limit = 3;
  const extra = links.slice(limit);
  const disclosure = extra.length
    ? html` · <details class="more-keywords"><summary><span class="sr-only">Additional keywords</span><span class="when-closed" aria-hidden="true">[…]</span><span class="when-open" aria-hidden="true">[less]</span></summary> ${join(extra, ' · ')}</details>`
    : '';
  return html`<div class="keywords" aria-label="Keywords">${join(links.slice(0, limit), ' · ')}${disclosure}</div>`;
}

/** Compact report and copy controls for publication bylines. */
function publicationActions(id: string, origin: string, copy: 'short' | 'full'): SafeHtml {
  const copiedPath = copy === 'full' ? publicationPath(id) : `/p/${id.slice(0, 12)}`;
  const copyTitle = copy === 'full' ? 'Copy publication link' : 'Copy short publication link';
  return html`<span class="pub-actions"><button type="button" class="report-link report-quiet" data-report-id="${id}" aria-label="Report publication" title="Report publication">${FLAG_ICON}<span class="report-label sr-only">Report</span></button><button type="button" class="copy-link" data-copy-url="${origin}${copiedPath}" aria-label="Copy publication link" title="${copyTitle}">${LINK_ICON}${CHECK_ICON}</button></span>`;
}

function publicationMetrics(row: Record<string, unknown>, id: string, count: number | null, citationHref?: string): SafeHtml {
  const label =
    count === null
      ? 'Papers in this campaign'
      : citationHref
        ? plural(count, 'citing publication', 'citing publications')
        : plural(count, 'citation', 'citations');
  const countText = count === null ? '' : html`<span aria-hidden="true">${count.toLocaleString('en-US')}</span>`;
  const citation = html`${QUOTE_ICON}${countText}<span class="sr-only">${label}</span>`;
  const countMarker = citationHref
    ? html`<a class="citation-count" href="${citationHref}" title="${label}">${citation}</a>`
    : html`<span class="citation-count" title="${label}">${citation}</span>`;
  return html`<span class="publication-metrics">${countMarker}${voteScore(id, row.upvotes, row.downvotes)}</span>`;
}

type BylineOptions = { view?: 'card'; attribution?: string } | { view: 'publication'; citingCount: number | null };

export function publicationByline(row: Record<string, unknown>, id: string, origin: string, options: BylineOptions = {}): SafeHtml {
  const publication = options.view === 'publication';
  const attribution = publication ? undefined : options.attribution;
  const x = keyX(row.public_key);
  const statuses = accountStatuses(asAccounts(row.admission_accounts), asAccounts(row.current_accounts));
  const provenAt = isoTime(row.proven_at);
  const timeTitle = publication
    ? ''
    : html` title="Earliest trusted timestamp retained by sciscape: this signed publication existed by this time"`;
  const timestamp = provenAt
    ? html`${META_SEPARATOR}<span>by <time datetime="${provenAt}"${timeTitle}>${formatTime(provenAt)}</time></span>`
    : '';
  // The reader needs a slot for a timestamp it discovers after the server has rendered the page.
  const date =
    publication || provenAt ? html`<span class="pub-date"${publication ? html` data-publication-time` : ''}>${timestamp}</span>` : '';
  const metrics = publication ? publicationMetrics(row, id, options.citingCount, '#cited-by') : '';
  return html`<div class="pub-meta"><div class="pub-byline">${statuses.length ? accountBadges(statuses, row.publisher_names, true, x) : signerLink(x)}${row.revoked === true ? html`<span class="revoked">key revoked</span>` : ''}${attribution ? html` <span class="small muted">${attribution}</span>` : ''}<span class="pub-time-action">${date}${META_SEPARATOR}${publicationActions(id, origin, publication ? 'full' : 'short')}</span></div>${metrics}</div>`;
}

/** A lazy-loaded slot for the first PNG or JPEG display item; the browser verifies it before showing it. */
export function figureThumbnail(row: Record<string, unknown>, id: string, title: string, className = 'pub-thumbnail'): SafeHtml | null {
  const preview = firstPreviewImage(row.display);
  const descriptors = asStrings(row.descriptors).filter((d) => checkArchiveUrl(d) !== null);
  return preview && descriptors.length
    ? html`<div class="${className}" data-sci-id="${id}" data-sci-path="${preview.path}" data-sci-descriptors="${safeJson(descriptors)}" data-sci-alt="${preview.caption ?? `Figure for ${title}`}" aria-busy="true"></div>`
    : null;
}

export function renderRow(
  row: Record<string, unknown>,
  sort: Sort,
  origin: string,
  filters: Filters = {},
  attribution?: string,
  badge?: SafeHtml,
): SafeHtml {
  const id = typeof row.id === 'string' && DIGEST_RE.test(row.id) ? row.id : null;
  if (!id) return html``;
  const title = typeof row.title === 'string' ? row.title : id;
  const count = Number(row.citing_publications) || 0;
  const categories = asCategories(row.categories);
  const tags = new Map<string, string>();
  for (const keyword of asStrings(row.keywords)) {
    const tag = normalizeTag(keyword);
    if (tag && !tags.has(tag)) tags.set(tag, keyword);
  }
  const tagLinks = [...tags].map(([tag, label]) => {
    const next = [...new Set([...(filters.tags ?? []), tag])].sort();
    return next.length > 5
      ? html`<span>${label}</span>`
      : html`<a href="/${homeSearch({ ...filters, range: dateRange(filters), tags: next }, sort)}" rel="nofollow">${label}</a>`;
  });
  const thumbnail = figureThumbnail(row, id, title);
  return html`<article class="pub" data-id="${id}">
<div class="pub-heading"><a class="title" href="${publicationPath(id)}">${title}</a>${badge ? html` ${badge}` : ''}${publicationMetrics(row, id, count)}</div>
${publicationByline(row, id, origin, { attribution })}
<div class="pub-body${thumbnail ? ' with-figure' : ''}">
<div class="pub-text">
<p class="summary"><span class="abstract-text">${excerptSafeAbstract(row.abstract)}</span></p>
${tagLinks.length || categories.length ? html`<div class="publication-topics">${keywordList(tagLinks)}${tagLinks.length && categories.length ? html`<span class="topic-separator" aria-hidden="true"> · </span>` : ''}${categoryLinks(categories)}</div>` : ''}
</div>
${thumbnail}
</div>
</article>`;
}
