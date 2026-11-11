/** Shared Landscape figure helper (`context.figure`). Sizes use SVG attributes because the page CSP forbids inline styles. */
import type { LandscapeFigure } from '../landscape/interface.ts';
import { html, type SafeHtml } from './html.ts';

const r1 = (n: number): string => (Math.round(n * 10) / 10).toString();

/** The small figure beside a publication. */
export function landscapeFigure(figure: LandscapeFigure): SafeHtml {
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
