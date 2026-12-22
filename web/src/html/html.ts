/**
 * Auto-escaping HTML templates. Interpolated values are escaped unless they are `SafeHtml`
 * produced by this module. Attribute values must always be double-quoted in templates.
 */

export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"'`]/g, (c) => ESCAPES[c] ?? c);
}

type Value = SafeHtml | string | number | boolean | null | undefined | readonly Value[];

function render(value: Value): string {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: Value[]): SafeHtml {
  let out = strings[0] ?? '';
  for (let i = 0; i < values.length; i++) {
    out += render(values[i] as Value) + (strings[i + 1] ?? '');
  }
  return new SafeHtml(out);
}

/** Join fragments with a separator (escaped if a string). */
export function join(items: readonly SafeHtml[], separator: SafeHtml | string = ''): SafeHtml {
  const sep = render(separator);
  return new SafeHtml(items.map((i) => i.value).join(sep));
}

/**
 * Serialize a value as JSON safe to embed in `<script type="application/ld+json">` or an
 * attribute: `<`, `>`, `&`, U+2028 and U+2029 become `\uXXXX` escapes, so the text can never
 * close the script element or start a comment.
 */
export function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function jsonLdScript(value: unknown): SafeHtml {
  return new SafeHtml(`<script type="application/ld+json">${safeJson(value)}</script>`);
}

/** Format a timestamp for display (UTC, minute precision) or return the input unchanged. */
export function formatTime(value: unknown): string {
  if (typeof value !== 'string') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function isoTime(value: unknown): string {
  if (typeof value !== 'string') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** Truncate text to at most `max` code points at a word boundary, adding an ellipsis. */
export function truncate(text: string, max: number): string {
  const points = Array.from(text.replace(/\s+/g, ' ').trim());
  if (points.length <= max) return points.join('');
  const cut = points.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** The first sentences of a text, at most `max` code points; a long first sentence is truncated. */
export function leadSentences(text: string, count = 2, max = 280): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  let out = '';
  for (const sentence of clean.split(/(?<=[.!?]["'”’)\]]?)\s+(?=["“'‘([]?[\p{Lu}\p{N}])/u).slice(0, count)) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (out && Array.from(next).length > max) break;
    out = next;
  }
  return truncate(out, max);
}

/** The brand in running text, styled like the header wordmark so lowercase reads as a name (DESIGN.md). */
export const BRAND = html`<span class="wordmark">sciscape</span>`;
