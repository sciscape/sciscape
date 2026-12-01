/** Minimalist 16x16 line icons for scientific discipline fields. */
import { html, type SafeHtml } from './html.ts';

function icon(paths: SafeHtml): SafeHtml {
  return html`<svg class="field-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const ICONS: Readonly<Record<string, SafeHtml>> = {
  // All fields: 4-node constellation
  all: icon(
    html`<circle cx="6" cy="6" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="17" r="2"/><path d="M8 6.2 16 6.8M6.3 8 6.8 16M17.7 9 17.2 15M9 17.7 15 17.2"/>`,
  ),
  // Neuroscience: brain in profile
  neuroscience: icon(
    html`<path d="M5.8 15.5a3.7 3.7 0 0 1-2.7-5.7 4 4 0 0 1 3.5-4.3 4.5 4.5 0 0 1 6.1-1 4 4 0 0 1 5.4 2.4 4.4 4.4 0 0 1 1.4 7.7c.2 2.2-1.9 3.4-4.4 2.7L15 20.5h-2.8l-.9-3.1H8.5a3 3 0 0 1-2.7-1.9Z"/><path d="M7.6 8.6a2.7 2.7 0 0 0 1.1 4.6m4-8.7c-1.2 1.2-1.2 2.8-.2 3.9m5.6-1.5c-1.7.3-2.8 1.4-2.8 2.9m4.2 4.8h-4.8a2.7 2.7 0 0 1-2.7-2.7m-.7 5.5 1.5-1.5"/>`,
  ),
  // Mathematics: clean summation sigma
  mathematics: icon(html`<path d="M18 5H6l6.5 7L6 19h12"/>`),
  // Astronomy: ringed planet & star
  astronomy: icon(html`<circle cx="12" cy="12" r="5"/><path d="M3.2 15.2c1.8 2 15.8-4.4 17.6-6.4"/><path d="M19 4v2m-1-1h2"/>`),
  // Physics: atomic orbitals & nucleus
  physics: icon(
    html`<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(30 12 12)"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-30 12 12)"/>`,
  ),
  // Biology: DNA double helix
  biology: icon(
    html`<path d="M7 3c0 5 10 5 10 9s-10 4-10 9"/><path d="M17 3c0 5-10 5-10 9s10 4 10 9"/><path d="M8.5 6.5h7M9 12h6M8.5 17.5h7"/>`,
  ),
  // Chemistry: Erlenmeyer flask
  chemistry: icon(html`<path d="M9 3h6M10 3v5.5L5.2 17.6A2 2 0 0 0 7 20.5h10a2 2 0 0 0 1.8-2.9L14 8.5V3"/><path d="M7.6 15h8.8"/>`),
  // Earth & Environmental Sciences: globe with meridian & equator
  'earth-and-environmental-sciences': icon(
    html`<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17"/><ellipse cx="12" cy="12" rx="4.2" ry="9"/>`,
  ),
  // Computer Science: code brackets
  'computer-science': icon(html`<path d="m7.8 6.6-5.3 5.4 5.3 5.4m8.4-10.8 5.3 5.4-5.3 5.4m-2.4-13-3.6 15.2"/>`),
  // Machine Learning: layers of a neural network
  'machine-learning': icon(
    html`<path d="m5.6 6.4 4.8 1.2M5.1 7.2l5.8 7.6m-5.8 2 5.8-7.6m-5.3 8.4 4.8-1.2m3.1-7.6 5 2.4m-5 4 5-2.4"/><circle cx="4" cy="6" r="1.7"/><circle cx="4" cy="18" r="1.7"/><circle cx="12" cy="8" r="1.7"/><circle cx="12" cy="16" r="1.7"/><circle cx="20" cy="12" r="1.7"/>`,
  ),
  // Engineering: wrench
  engineering: icon(
    html`<path d="M20.7 4.9a5.7 5.7 0 0 1-7.1 7.6L6 20.1a2 2 0 0 1-2.8-2.8l7.6-7.6a5.7 5.7 0 0 1 7.6-7.1l-3.2 3.3.5 2.6 2.6.5Z"/>`,
  ),
  // Medicine: medical cross inside soft frame
  medicine: icon(html`<path d="M9.5 4h5v5.5H20v5h-5.5V20h-5v-5.5H4v-5h5.5Z"/>`),
  // Linguistics: speech bubble
  linguistics: icon(
    html`<path d="M20.5 11.5a7.5 7.5 0 0 1-7.5 7.5H8l-4.5 2 1.3-4.2a7.5 7.5 0 0 1 6.2-12.8h2a7.5 7.5 0 0 1 7.5 7.5Z"/><path d="M8 10h8m-8 4h5"/>`,
  ),
  // History: open book
  history: icon(
    html`<path d="M12 6.5C9.6 4.6 6.1 4 3 4.8v13c3.1-.8 6.6-.2 9 1.7 2.4-1.9 5.9-2.5 9-1.7v-13c-3.1-.8-6.6-.2-9 1.7Zm0 0v13"/>`,
  ),
};

const FALLBACK_ICON = icon(html`<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/>`);

export function fieldIcon(slug: string): SafeHtml {
  return ICONS[slug] ?? FALLBACK_ICON;
}
