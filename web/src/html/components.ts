/** HTML fragments shared by the catalog list and publication pages. */
import { ACCOUNT_LABELS, type Account, affiliation, parseAccountFilter } from '../shared/affiliations.ts';
import { categoryTopic } from '../shared/categories.ts';
import { isKeyX, SCHEME_RE, shortKey } from '../shared/ids.ts';
import { html, type SafeHtml } from './html.ts';

export function asAccounts(value: unknown): Account[] {
  if (!Array.isArray(value)) return [];
  const out: Account[] = [];
  for (const item of value) {
    if (item && typeof item === 'object') {
      const { type, id } = item as { type?: unknown; id?: unknown };
      if (typeof type === 'string' && typeof id === 'string') out.push({ type, id });
    }
  }
  return out;
}

export interface Category {
  scheme: string;
  code: string;
}

export function asCategories(value: unknown): Category[] {
  if (!Array.isArray(value)) return [];
  const out: Category[] = [];
  for (const item of value) {
    if (item && typeof item === 'object') {
      const { scheme, code } = item as { scheme?: unknown; code?: unknown };
      if (typeof scheme === 'string' && typeof code === 'string') out.push({ scheme, code });
    }
  }
  return out;
}

export function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function keyX(publicKey: unknown): string | null {
  const x = publicKey && typeof publicKey === 'object' ? (publicKey as { x?: unknown }).x : undefined;
  return isKeyX(x) ? x : null;
}

/** Category links selecting the exact scheme and code. */
export function categoryLinks(categories: readonly Category[]): SafeHtml {
  if (!categories.length) return html``;
  return html`<div class="categories">${categories.map((c, i) => {
    const { text, href, title } = categoryTopic(c.scheme, c.code, 'catalog');
    const link = SCHEME_RE.test(c.scheme)
      ? html`<a class="${i === 0 ? 'primary' : ''}" href="${href}" rel="nofollow" title="${title}">${text}</a>`
      : html`<span>${text}</span>`;
    return html`<span class="category-item">${i ? html`<span class="category-separator" aria-hidden="true"> · </span>` : ''}${link}</span>`;
  })}</div>`;
}

/** Signer link filtering the catalog by `public_key.x`. */
export function signerLink(x: string | null): SafeHtml {
  if (!x) return html`<span class="identity">unknown key</span>`;
  return html`<a class="identity" href="/?key=${encodeURIComponent(x)}" rel="nofollow" title="Signer key x: ${x}">${shortKey(x)}</a>`;
}

function accountKey(a: Account): string {
  return `${a.type}\u0000${a.id}`;
}

export interface AccountStatus {
  account: Account;
  atAdmission: boolean;
  current: boolean;
}

export function accountStatuses(admission: readonly Account[], current: readonly Account[]): AccountStatus[] {
  const map = new Map<string, AccountStatus>();
  for (const a of admission) map.set(accountKey(a), { account: a, atAdmission: true, current: false });
  for (const a of current) {
    const existing = map.get(accountKey(a));
    if (existing) existing.current = true;
    else map.set(accountKey(a), { account: a, atAdmission: false, current: true });
  }
  return [...map.values()];
}

export function statusLabel(s: AccountStatus): string {
  if (s.atAdmission && s.current) return 'verified at admission and currently';
  if (s.atAdmission) return 'verified at admission; not currently verified';
  return 'currently verified; not at admission';
}

export function publisherNameFor(s: AccountStatus, publisherNames: unknown) {
  const names = Array.isArray(publisherNames) ? publisherNames : [];
  return names.find((n: unknown) => {
    if (!n || typeof n !== 'object') return false;
    const v = n as { account?: Account; name?: unknown };
    return (
      v.account?.type === s.account.type &&
      v.account?.id === s.account.id &&
      typeof v.name === 'string' &&
      v.name.length > 0 &&
      [...v.name].length <= 80
    );
  }) as { name: string } | undefined;
}

export function affiliationLink(account: Account, includeDomainType = false): SafeHtml {
  const { text, href, icon, label } = affiliation(account, includeDomainType);
  if (!href) return html`<bdi>${text}</bdi>`;
  return html`<a href="${href}" rel="nofollow" aria-label="${label ?? text}"><span class="affiliation-icon affiliation-icon--${icon}" aria-hidden="true"></span><bdi>${text}</bdi></a>`;
}

/** Account associations with their verification status (catalog data). */
export function accountBadges(
  statuses: readonly AccountStatus[],
  publisherNames: unknown = [],
  compact = false,
  x: string | null = null,
): SafeHtml {
  if (!statuses.length) return html``;
  return html`<span class="accounts">${statuses.map((s) => {
    const named = publisherNameFor(s, publisherNames);
    let publisher = html``;
    if (named) {
      const name = html`<bdi class="publisher-name" title="Publisher name declared in this verified account association">${named.name}</bdi>`;
      const account = compact && s.atAdmission ? parseAccountFilter(`${s.account.type}:${s.account.id}`) : null;
      if (account) {
        const href = `/?${new URLSearchParams({ account: `${account.type}:${account.id}` })}`;
        const label = ACCOUNT_LABELS[account.type];
        publisher = html`<a class="publisher-link" href="${href}" rel="nofollow" title="Filter publications by ${label} account ${account.id}">${name}</a>`;
      } else if (compact && x) {
        publisher = html`<a class="publisher-link" href="/?key=${encodeURIComponent(x)}" rel="nofollow" title="Signer key x: ${x}">${name}</a>`;
      } else {
        publisher = name;
      }
    } else if (compact && x) {
      publisher = signerLink(x);
    }
    const cls = s.current ? 'account current' : 'account lapsed';
    const label = statusLabel(s);
    const inner = affiliationLink(s.account, !compact);
    return html`<span class="${cls}" title="${label}">${publisher}${named || (compact && x) ? (compact ? html` <span class="account-affiliation">(${inner})</span>` : html` · ${inner}`) : inner}<span class="sr-only"> (${label})</span>${s.current ? '' : html`<span class="lapsed-mark" aria-hidden="true">*</span>`}</span>`;
  })}</span>`;
}

export const QUOTE_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h7v7c0 4-2 6-6 7l-1-2c3-1 4-2 4-5H3V5zm11 0h7v7c0 4-2 6-6 7l-1-2c3-1 4-2 4-5h-4V5z"/></svg>`;

export const FLAG_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4m0 0c5-4 9 4 14 0v11c-5 4-9-4-14 0"/></svg>`;

export const LINK_ICON = html`<svg class="copy-link-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>`;

export const CHECK_ICON = html`<svg class="copy-check-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>`;

export const VOTE_ICON = html`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6-6 6 6M6 15l6 6 6-6"/></svg>`;

/** Net account contribution, with the full signed opinions on the paper page. */
export function voteScore(id: string, up: unknown, down: unknown): SafeHtml {
  const u = Math.max(0, Number(up) || 0);
  const d = Math.max(0, Number(down) || 0);
  const score = u - d;
  const formatted = score.toLocaleString('en-US', { signDisplay: 'exceptZero' });
  const tone = score > 0 ? 'positive' : score < 0 ? 'negative' : 'neutral';
  return html`<a class="citation-count vote-score ${tone}" href="/p/${id}#votes" aria-label="Net score ${formatted}: ${u} account upvotes, ${d} account downvotes. View votes" title="${u} account upvotes, ${d} account downvotes"><span aria-hidden="true">${VOTE_ICON}<span class="vote-value">${formatted}</span></span></a>`;
}
