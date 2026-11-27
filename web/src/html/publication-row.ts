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

/** Compact report and copy controls, shared by catalog rows and tree leaves. */
export function publicationActions(id: string, origin: string): SafeHtml {
  return html`<span class="pub-actions"><button type="button" class="report-link report-quiet" data-report-id="${id}" aria-label="Report publication" title="Report publication">${FLAG_ICON}<span class="report-label sr-only">Report</span></button><button type="button" class="copy-link" data-copy-url="${origin}/p/${id.slice(0, 12)}" aria-label="Copy publication link" title="Copy short publication link">${LINK_ICON}${CHECK_ICON}</button></span>`;
}

export function publicationByline(row: Record<string, unknown>, id: string, origin: string, attribution?: string): SafeHtml {
  const x = keyX(row.public_key);
  const provenAt = isoTime(row.proven_at);
  const statuses = accountStatuses(asAccounts(row.admission_accounts), asAccounts(row.current_accounts));
  return html`<div class="pub-meta"><div class="pub-byline">${statuses.length ? accountBadges(statuses, row.publisher_names, true, x) : signerLink(x)}${row.revoked === true ? html`<span class="revoked">key revoked</span>` : ''}${attribution ? html` <span class="small muted">${attribution}</span>` : ''}<span class="pub-time-action">${provenAt ? html`<span class="pub-date"><span class="meta-separator" aria-hidden="true">·</span><span>by <time datetime="${provenAt}" title="Earliest trusted timestamp retained by sciscape: this signed publication existed by this time">${formatTime(provenAt)}</time></span></span>` : ''}<span class="meta-separator" aria-hidden="true">·</span>${publicationActions(id, origin)}</span></div></div>`;
}

export function renderRow(row: Record<string, unknown>, sort: Sort, origin: string, filters: Filters = {}, attribution?: string): SafeHtml {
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
  const countLabel = plural(count, 'citation', 'citations');
  const preview = firstPreviewImage(row.display);
  const descriptors = asStrings(row.descriptors).filter((d) => checkArchiveUrl(d) !== null);
  const thumbnail =
    preview && descriptors.length
      ? html`<div class="pub-thumbnail" data-sci-id="${id}" data-sci-path="${preview.path}" data-sci-descriptors="${safeJson(descriptors)}" data-sci-alt="${preview.caption ?? `Figure for ${title}`}" aria-busy="true"></div>`
      : null;
  return html`<article class="pub" data-id="${id}">
<div class="pub-heading"><a class="title" href="${publicationPath(id)}">${title}</a><span class="publication-metrics"><span class="citation-count" title="${countLabel}">${QUOTE_ICON}<span aria-hidden="true">${count.toLocaleString('en-US')}</span><span class="sr-only">${countLabel}</span></span>${voteScore(id, row.upvotes, row.downvotes)}</span></div>
${publicationByline(row, id, origin, attribution)}
<div class="pub-body${thumbnail ? ' with-figure' : ''}">
<div class="pub-text">
<p class="summary"><span class="abstract-text">${excerptSafeAbstract(row.abstract)}</span></p>
${tagLinks.length || categories.length ? html`<div class="publication-topics">${keywordList(tagLinks)}${tagLinks.length && categories.length ? html`<span class="topic-separator" aria-hidden="true"> · </span>` : ''}${categoryLinks(categories)}</div>` : ''}
</div>
${thumbnail}
</div>
</article>`;
}
