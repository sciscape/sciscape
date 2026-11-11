/** Server-rendered Landscape figures. Sizes use SVG attributes because the page CSP forbids inline styles. */
import type { LandscapeField, LandscapeFigure, LandscapeIssue } from '../landscape/issues.ts';
import { html, type SafeHtml } from './html.ts';
import { landscapeUrl } from './landscape.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Squarified treemap (Bruls, Huizing and van Wijk 2000): boxes in input order; sort values descending first. */
export function squarify(values: readonly number[], box: Box): Box[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const areas = values.map((value) => (value * box.w * box.h) / total);
  const out: Box[] = [];
  let rest = { ...box };
  let start = 0;
  while (start < areas.length) {
    const side = Math.min(rest.w, rest.h);
    const worst = (row: number[]): number => {
      const sum = row.reduce((a, b) => a + b, 0);
      return Math.max((side * side * Math.max(...row)) / (sum * sum), (sum * sum) / (side * side * Math.min(...row)));
    };
    const row = [areas[start] ?? 0];
    let end = start + 1;
    while (end < areas.length && worst([...row, areas[end] ?? 0]) <= worst(row)) row.push(areas[end++] ?? 0);
    const sum = row.reduce((a, b) => a + b, 0);
    if (rest.w >= rest.h) {
      const w = sum / rest.h;
      let y = rest.y;
      for (const area of row) {
        out.push({ x: rest.x, y, w, h: area / w });
        y += area / w;
      }
      rest = { x: rest.x + w, y: rest.y, w: rest.w - w, h: rest.h };
    } else {
      const h = sum / rest.w;
      let x = rest.x;
      for (const area of row) {
        out.push({ x, y: rest.y, w: area / h, h });
        x += area / h;
      }
      rest = { x: rest.x, y: rest.y + h, w: rest.w, h: rest.h - h };
    }
    start = end;
  }
  return out;
}

const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();
const count = (n: number): string => n.toLocaleString('en-US');
const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** Roman numeral of each featured field, in issue order. */
export function fieldNumerals(issue: LandscapeIssue): Map<string, string> {
  return new Map(issue.fields.filter((field) => field.picks).map((field, index) => [field.key, NUMERALS[index] ?? String(index + 1)]));
}

/** Greedy word wrap for SVG text, which does not wrap; Instrument Serif averages about 0.45 em per character. */
function wrap(text: string, width: number, size: number): string[] {
  const perLine = Math.max(4, Math.floor(width / (size * 0.45)));
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last && `${last} ${word}`.length <= perLine) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Figure 1: every field as an area proportional to its papers. Featured fields link to their section. */
export function terrainFigure(issue: LandscapeIssue, selected?: LandscapeField): SafeHtml {
  const W = 1000;
  const H = 400;
  const fields = [...issue.fields].sort((a, b) => b.papers - a.papers);
  const boxes = squarify(
    fields.map((field) => field.papers),
    { x: 0, y: 0, w: W, h: H },
  );
  const total = fields.reduce((sum, field) => sum + field.papers, 0);
  const numerals = fieldNumerals(issue);
  const cells = fields.map((field, index) => {
    const box = boxes[index] ?? { x: 0, y: 0, w: 0, h: 0 };
    const x = box.x + 1.5;
    const y = box.y + 1.5;
    const w = Math.max(0, box.w - 3);
    const h = Math.max(0, box.h - 3);
    const tone = field === selected ? 'current' : field.picks ? 'featured' : 'other';
    const size = w > 320 && h > 160 ? 30 : w > 150 && h > 90 ? 21 : 14;
    const lines = w > 60 && h > 40 ? wrap(field.picks ? field.short : field.name, w - 24, size) : [];
    const fits = lines.length * size * 1.1 + 34 <= h;
    const numeral = numerals.get(field.key);
    const body = html`<rect class="lt-cell lt-${tone}" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"><title>${field.name}: ${count(field.papers)} papers</title></rect>
${fits ? lines.map((line, i) => html`<text class="lt-name lt-${tone}-ink" x="${r1(x + 12)}" y="${r1(y + 10 + size * 1.1 * (i + 0.85))}" font-size="${size}">${line}</text>`) : ''}
${h > 30 && w > 44 ? html`<text class="lt-count lt-${tone}-ink" x="${r1(x + 12)}" y="${r1(y + h - 11)}" font-size="12">${count(field.papers)}${numeral && w > 90 ? ` · ${numeral}` : ''}</text>` : ''}`;
    return field.picks
      ? html`<a href="${landscapeUrl(issue, field)}#papers" aria-label="${field.name}, ${count(field.papers)} papers">${body}</a>`
      : html`<g>${body}</g>`;
  });
  return html`<figure class="landscape-figure" aria-labelledby="terrain-caption">
<figcaption id="terrain-caption"><span class="landscape-fig-title">Figure 1. The terrain</span> <span class="landscape-fig-note">Area = papers, ${count(total)} in all. Green fields are featured below.</span></figcaption>
<svg viewBox="0 0 ${W} ${H}" class="landscape-terrain" role="group" aria-label="Papers per field">${cells}</svg>
<details class="landscape-table-toggle"><summary>Show as a table</summary>
<table class="landscape-dashboard">
<thead><tr><th scope="col">Field</th><th scope="col">Papers</th><th scope="col">Citations</th><th scope="col">Swarms</th></tr></thead>
<tbody>${fields.map(
    (field) =>
      html`<tr><th scope="row">${field.picks ? html`<a href="${landscapeUrl(issue, field)}#papers">${field.name}</a>` : field.name}</th><td>${count(field.papers)}</td><td>${count(field.citations)}</td><td>${field.swarms}</td></tr>`,
  )}</tbody>
</table>
</details>
</figure>`;
}

/** Figure 2: citations from other catalog papers, per paper, for fields holding at least 5% of papers. */
export function citationsFigure(issue: LandscapeIssue): SafeHtml {
  const total = issue.fields.reduce((sum, field) => sum + field.papers, 0);
  const rows = issue.fields
    .filter((field) => field.papers >= total * 0.05)
    .map((field) => ({ field, rate: field.citations / field.papers }))
    .sort((a, b) => b.rate - a.rate);
  const top = Math.ceil(Math.max(...rows.map((row) => row.rate)) + 0.25);
  const leader = rows[0];
  return html`<figure class="landscape-figure landscape-cites" aria-labelledby="cites-caption">
<figcaption id="cites-caption"><span class="landscape-fig-title">Figure 2. Who gets read</span> <span class="landscape-fig-note">Citations from other catalog papers, per paper.${leader ? ` ${leader.field.short} leads with ${leader.rate.toFixed(1)}.` : ''}</span></figcaption>
<div class="landscape-dots">${rows.map(
    ({ field, rate }, index) => html`<span>${field.short}</span>
<svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="lt-track" x="0" y="4.6" width="100" height="0.8"></rect><rect class="${index === 0 ? 'lt-dot-top' : 'lt-dot'}" x="${r1(Math.max(0, (rate / top) * 100 - 0.9))}" y="0.5" width="1.8" height="9"></rect></svg>
<span class="landscape-dots-value">${rate.toFixed(1)}</span>`,
  )}
<span></span><span class="landscape-dots-axis">${Array.from({ length: top + 1 }, (_, i) => html`<span>${i}</span>`)}</span><span></span>
</div>
</figure>`;
}

/** Figure 3: how the issue was assembled, from catalog to essays. */
export function processFigure(issue: LandscapeIssue): SafeHtml {
  const featured = issue.fields.filter((field) => field.picks);
  const picks = featured.reduce((n, field) => n + (field.picks?.length ?? 0), 0);
  const steps: [string, string][] = [
    [count(issue.totals.publications), 'papers in the catalog'],
    [String(issue.fields.length), 'fields, from arXiv categories, titles and keywords'],
    [String(featured.length), 'largest fields, one curator agent each'],
    [String(picks), 'papers chosen from titles and abstracts'],
    [String(issue.essays.length), 'essays by more agents, written independently'],
  ];
  const arrow = html`<li class="landscape-flow-arrow" aria-hidden="true"><svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 7h18M14 2l5 5-5 5"></path></svg></li>`;
  return html`<figure class="landscape-figure" aria-labelledby="flow-caption">
<figcaption id="flow-caption"><span class="landscape-fig-title">Figure 3. How this issue was made</span></figcaption>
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
