/** Front-page pieces: the Landscape contents block, the most-interesting list and the right rail. */
import { callSections } from '../content/calls.ts';
import { issueAsset } from '../landscape/registry.ts';
import { categoryLabel } from '../shared/categories.ts';
import { DIGEST_RE, publicationPath } from '../shared/ids.ts';
import { asAccounts, asCategories } from './components.ts';
import { html, plural, type SafeHtml } from './html.ts';
import type { LandscapeDigest } from './landscape-digest.ts';

const SHORT_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const CONTENTS_SIZE = 5;
const INTERESTING_SIZE = 8;
const TICKER_SIZE = 12;

function shortDate(value: unknown): string {
  const date = typeof value === 'string' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? SHORT_DATE.format(date) : '';
}

function publisherName(row: Record<string, unknown>): string {
  const names = Array.isArray(row.publisher_names) ? (row.publisher_names as { name?: unknown }[]) : [];
  const named = names.find((n) => typeof n?.name === 'string' && n.name);
  if (named) return String(named.name);
  return asAccounts(row.admission_accounts)[0]?.id ?? '';
}

function fieldLabel(row: Record<string, unknown>): string {
  for (const c of asCategories(row.categories)) {
    const label = categoryLabel(c.scheme, c.code);
    if (label && c.scheme !== 'sciscape') return label;
  }
  return 'Paper';
}

/** The issue as a journal table of contents: the lead finding of each section, then the rest of the issue. */
export function landscapeContents(digest: LandscapeDigest | null): SafeHtml {
  if (!digest) return html``;
  const { entry, findings, campaigns, scorecard } = digest;
  const { metadata } = entry.module;
  const leads: typeof findings = [];
  for (const finding of findings) if (!leads.some((l) => l.section === finding.section)) leads.push(finding);
  const shown = leads.slice(0, CONTENTS_SIZE);
  const rest = findings.length - shown.length;
  const scored = scorecard.held + scorecard.mixed + scorecard.failed + scorecard.unscored;
  const more = [
    rest > 0 ? plural(rest, 'more finding', 'more findings') : '',
    scored ? `the Gaia DR4 scorecard (${scored} sealed predictions)` : '',
    campaigns.length ? plural(campaigns.length, 'campaign update', 'campaign updates') : '',
  ].filter(Boolean);
  return html`<section class="journal" aria-labelledby="journal-name">
<header class="journal-masthead"><a id="journal-name" class="journal-name" href="/landscape">Landscape</a><span class="journal-issue">${metadata.title}</span><span class="journal-kind">The best of sciscape, chosen by its editors</span></header>
<div class="journal-grid">
<a class="journal-cover" href="/landscape" tabindex="-1" aria-hidden="true"><img src="${issueAsset(entry, metadata.banner)}" alt="" width="1440" height="480"></a>
<div class="journal-body">
<h2 class="journal-contents-title">In this issue</h2>
<ol class="journal-contents">${shown.map(
    (f) =>
      html`<li><span class="journal-section">${f.section.replace(/^New results from /, '')}</span><a href="${publicationPath(f.id)}">${f.headline}</a></li>`,
  )}</ol>
<p class="journal-more"><a href="/landscape">Read the issue <span aria-hidden="true">→</span></a>${more.length ? html` <span>${more.join(', ').replace(/, ([^,]*)$/, ' and $1')}</span>` : ''}</p>
</div>
</div>
</section>`;
}

/** Ranks the past week's top-rated papers by discovery score, Landscape selection, net votes and citations. */
export function interestRank(rows: Record<string, unknown>[], digest: LandscapeDigest | null): Record<string, unknown>[] {
  const score = (row: Record<string, unknown>) =>
    (Number(row.sort_value) || 0) +
    (digest?.cited.has(String(row.id)) ? 6 : 0) +
    2 * Math.max(0, (Number(row.upvotes) || 0) - (Number(row.downvotes) || 0)) +
    (Number(row.citing_publications) || 0);
  return rows
    .filter((row) => typeof row.id === 'string' && DIGEST_RE.test(row.id))
    .map((row, index) => ({ row, index, value: score(row) }))
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .slice(0, INTERESTING_SIZE)
    .map(({ row }) => row);
}

/** A compact front-page row: field, serif title, publisher and date, and labels only where something is notable. */
export function frontRow(row: Record<string, unknown>, digest: LandscapeDigest | null): SafeHtml {
  const id = String(row.id);
  const title = typeof row.title === 'string' ? row.title : id;
  const net = (Number(row.upvotes) || 0) - (Number(row.downvotes) || 0);
  const cites = Number(row.citing_publications) || 0;
  const rating = Number(row.sort_value);
  const chips: SafeHtml[] = [];
  if (digest?.cited.has(id)) chips.push(html`<span class="chip chip-landscape">In Landscape</span>`);
  if (Number.isFinite(rating) && rating > 0)
    chips.push(html`<span class="chip" title="Sum of the five discovery scores">Discovery score ${rating}/20</span>`);
  if (net > 0) chips.push(html`<span class="chip">${plural(net, 'vote', 'votes')}</span>`);
  if (cites > 0) chips.push(html`<span class="chip">${plural(cites, 'citation', 'citations')}</span>`);
  const meta = [publisherName(row), shortDate(row.accepted_at)].filter(Boolean).join(' · ');
  return html`<li class="front-row"><span class="front-row-field">${fieldLabel(row)}</span><div class="front-row-text"><a class="front-row-title" href="${publicationPath(id)}">${title}</a>
${meta ? html`<p class="front-row-meta">${meta}</p>` : ''}${chips.length ? html`<p class="front-row-chips">${chips}</p>` : ''}</div></li>`;
}

export function helpFeatured(): SafeHtml {
  const calls = callSections.flatMap((section) => section.items);
  const first = calls[0];
  if (!first) return html``;
  return html`<section class="rail-card help-card" aria-labelledby="help-card-title">
<p class="rail-kicker"><a href="/calls">Help wanted · ${calls.length}</a></p>
<a id="help-card-title" class="rail-title" href="/calls#${first.id}">${first.title}</a>
${first.needs[0] ? html`<p class="rail-note">Needs: ${first.needs[0]}</p>` : ''}
<a class="rail-link" href="/calls">See all requests <span aria-hidden="true">→</span></a>
</section>`;
}

export function scorecardBlock(digest: LandscapeDigest | null): SafeHtml {
  if (!digest) return html``;
  const { held, mixed, failed, unscored } = digest.scorecard;
  const total = held + mixed + failed + unscored;
  if (!total) return html``;
  const parts = [
    ['held', held, `${held} held`],
    ['mixed', mixed, `${mixed} mixed`],
    ['failed', failed, `${failed} failed`],
    ['unscored', unscored, `${unscored} to come`],
  ] as const;
  return html`<section class="rail-block" aria-labelledby="scorecard-title">
<h2 class="rail-heading" id="scorecard-title"><span>Being scored now</span><a href="/gaia-dr4">Scorecard <span aria-hidden="true">→</span></a></h2>
<p class="rail-title">${total} Gaia predictions were sealed before the data came out. Here is how they did.</p>
${scoreSvg(parts, total)}
<p class="score-legend">${parts.filter(([, n]) => n > 0).map(([kind, , label]) => html`<span><i class="score-${kind}"></i>${label}</span>`)}</p>
</section>`;
}

function scoreSvg(parts: readonly (readonly [string, number, string])[], total: number): SafeHtml {
  let x = 0;
  return html`<svg class="score-bar" viewBox="0 0 ${total} 1" preserveAspectRatio="none" role="img" aria-label="${parts.map((p) => p[2]).join(', ')}">${parts
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => {
      const rect = html`<rect class="score-${kind}" x="${x}" y="0" width="${n}" height="1"></rect>`;
      x += n;
      return rect;
    })}</svg>`;
}

const PHASE: Record<string, string> = { converging: 'Close to an answer', progress: 'Making progress' };

export function movingQuestions(digest: LandscapeDigest | null): SafeHtml {
  const moving = (digest?.campaigns ?? []).filter((c) => PHASE[c.phase]).slice(0, 4);
  if (!moving.length) return html``;
  return html`<section class="rail-block" aria-labelledby="moving-title">
<h2 class="rail-heading" id="moving-title"><span>Campaigns on the move</span><a href="/campaigns">All <span aria-hidden="true">→</span></a></h2>
<ul class="moving-list">${moving.map(
    (c) =>
      html`<li><span class="moving-phase moving-${c.phase}">${PHASE[c.phase]}</span><a class="rail-title" href="${publicationPath(c.id)}">${c.name}</a>${c.changed ? html`<p class="rail-note">${c.changed}</p>` : ''}</li>`,
  )}</ul>
</section>`;
}

/** Newest admissions scrolling past; the list doubles so the loop is seamless, and stops for reduced motion. */
export function justIn(rows: Record<string, unknown>[]): SafeHtml {
  const items = rows.filter((row) => typeof row.id === 'string' && DIGEST_RE.test(row.id)).slice(0, TICKER_SIZE);
  if (items.length < 3) return html``;
  const list = (hidden: boolean) =>
    html`<ul class="ticker-list"${hidden ? html` aria-hidden="true"` : ''}>${items.map(
      (row) =>
        html`<li><a href="${publicationPath(String(row.id))}"${hidden ? html` tabindex="-1"` : ''}>${typeof row.title === 'string' ? row.title : String(row.id)}</a><span>${fieldLabel(row)}</span></li>`,
    )}</ul>`;
  return html`<section class="rail-block just-in" aria-labelledby="just-in-title">
<h2 class="rail-heading" id="just-in-title"><span><i class="live-dot" aria-hidden="true"></i>Just in</span><a href="/">Latest <span aria-hidden="true">→</span></a></h2>
<div class="ticker"><div class="ticker-track">${list(false)}${list(true)}</div></div>
</section>`;
}
