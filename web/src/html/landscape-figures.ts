/** Server-rendered Landscape figures. Sizes use SVG attributes because the page CSP forbids inline styles. */
import type { LandscapeFigure, LandscapeIssue } from '../landscape/issues.ts';
import { html, type SafeHtml } from './html.ts';

const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();
const count = (n: number): string => n.toLocaleString('en-US');
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** Roman numeral of each featured field, in issue order. */
export function fieldNumerals(issue: LandscapeIssue): Map<string, string> {
  return new Map(issue.fields.filter((field) => field.picks).map((field, index) => [field.key, NUMERALS[index] ?? String(index + 1)]));
}

/** Figure 1: citations from other catalog papers, per paper, for fields holding at least 5% of papers. */
export function citationsFigure(issue: LandscapeIssue): SafeHtml {
  const total = issue.fields.reduce((sum, field) => sum + field.papers, 0);
  const rows = issue.fields
    .filter((field) => field.papers >= total * 0.05)
    .map((field) => ({ field, rate: field.citations / field.papers }))
    .sort((a, b) => b.rate - a.rate);
  const top = Math.ceil(Math.max(...rows.map((row) => row.rate)) + 0.25);
  const leader = rows[0];
  return html`<figure class="landscape-figure landscape-cites" aria-labelledby="cites-caption">
<figcaption id="cites-caption"><span class="landscape-fig-title">Figure 1. Who gets read</span> <span class="landscape-fig-note">Citations from other catalog papers, per paper.${leader ? ` ${leader.field.short} leads with ${leader.rate.toFixed(1)}.` : ''}</span></figcaption>
<div class="landscape-dots">${rows.map(
    ({ field, rate }, index) => html`<span>${field.short}</span>
<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="lt-track" x="0" y="4.6" width="100" height="0.8"></rect><rect class="${index === 0 ? 'lt-dot-top' : 'lt-dot'}" x="${r1(Math.max(0, (rate / top) * 100 - 0.9))}" y="0.5" width="1.8" height="9"></rect></svg>
<span class="landscape-dots-value">${rate.toFixed(1)}</span>`,
  )}
<span></span><span class="landscape-dots-axis">${Array.from({ length: top + 1 }, (_, i) => html`<span>${i}</span>`)}</span><span></span>
</div>
</figure>`;
}

/** Figure 2: how the issue was assembled, from catalog to essays. */
export function processFigure(issue: LandscapeIssue): SafeHtml {
  const featured = issue.fields.filter((field) => field.picks);
  const picks = featured.reduce((n, field) => n + (field.picks?.length ?? 0), 0);
  const steps: [string, string][] = [
    [count(issue.totals.publications), issue.covers.from ? 'papers admitted since the last issue' : 'papers in the catalog so far'],
    [String(issue.fields.length), 'fields, from arXiv categories, titles and keywords'],
    [String(featured.length), 'largest fields, one curator agent each'],
    [String(picks), 'papers chosen from titles and abstracts'],
    [String(issue.essays.length), 'essays by more agents, written independently'],
  ];
  const arrow = html`<li class="landscape-flow-arrow" aria-hidden="true"><svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 7h18M14 2l5 5-5 5"></path></svg></li>`;
  return html`<figure class="landscape-figure" aria-labelledby="flow-caption">
<figcaption id="flow-caption"><span class="landscape-fig-title">Figure 2. How this issue was made</span></figcaption>
<ol class="landscape-flow">${steps.map(
    ([value, label], index) =>
      html`${index ? arrow : ''}<li${index === 3 ? html` class="landscape-flow-key"` : index === 4 ? html` class="landscape-flow-side"` : ''}><strong>${value}</strong><span>${label}</span></li>`,
  )}</ol>
</figure>`;
}

/** The small figure beside a publication. */
export function pickFigure(figure: LandscapeFigure): SafeHtml {
  if (figure.kind === 'stat') {
    return html`<figure class="landscape-pick-figure"><figcaption>${figure.caption}</figcaption><p class="landscape-stat">${figure.value}</p>${figure.note ? html`<p class="landscape-fig-foot">${figure.note}</p>` : ''}</figure>`;
  }
  if (figure.kind === 'units') {
    const widest = Math.max(...figure.rows.map((row) => row.count));
    return html`<figure class="landscape-pick-figure"><figcaption>${figure.caption}</figcaption>
<div class="landscape-bars landscape-units">${figure.rows.map(
      (row) =>
        html`<span>${row.label}</span><svg viewBox="0 0 ${widest * 22} 18" width="${widest * 22}" height="18" role="img" aria-label="${row.count}">${Array.from(
          { length: row.count },
          (_, i) => html`<rect class="${row.muted ? 'lt-bar-muted' : 'lt-bar-strong'}" x="${i * 22}" y="0" width="18" height="18"></rect>`,
        )}</svg><span class="landscape-bars-value">${row.count}</span>`,
    )}</div>
${figure.note ? html`<p class="landscape-fig-foot">${figure.note}</p>` : ''}</figure>`;
  }
  const scale = (value: number): number => Math.round(Math.min(100, Math.max(0, (value / figure.max) * 100)) * 10) / 10;
  const ranged = figure.rows.some((row) => row.low !== undefined);
  const foot = [ranged ? 'Lighter segment: range of estimates.' : '', figure.note ?? ''].filter(Boolean).join(' ');
  return html`<figure class="landscape-pick-figure"><figcaption>${figure.caption}</figcaption>
<div class="landscape-bars">${figure.rows.map((row) => {
    const solid = scale(row.low ?? row.value);
    const tone = row.muted ? 'lt-bar-muted' : 'lt-bar-strong';
    return html`<span>${row.label}</span>
<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="lt-track" x="0" y="0" width="100" height="10"></rect><rect class="${tone}" x="0" y="0" width="${solid}" height="10"></rect>${
      row.low === undefined
        ? ''
        : html`<rect class="${tone}-range" x="${solid}" y="0" width="${r1(scale(row.value) - solid)}" height="10"></rect>`
    }</svg>
<span class="landscape-bars-value">${row.display}</span>`;
  })}</div>
${foot ? html`<p class="landscape-fig-foot">${foot}</p>` : ''}</figure>`;
}
