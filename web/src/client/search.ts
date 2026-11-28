/** A search combobox: plain text is always available; structured filters are explicit choices. */
import { normalizeTag } from '../cursor.ts';
import { ACCOUNT_LABELS, type AccountType, parseAccountFilter, parseAccountSearch } from '../shared/affiliations.ts';
import { SUBJECT_GROUPS } from '../shared/categories.ts';
import { isKeyX } from '../shared/ids.ts';

export type SearchSuggestion = {
  label: string;
  kind: string;
  value: string;
} & ({ field: 'account'; accountType: AccountType } | { field: 'q' | 'subject' | 'key' | 'publisher' | 'tag' });

function accountSuggestion(account: NonNullable<ReturnType<typeof parseAccountFilter>>): SearchSuggestion {
  const { type, id } = account;
  return {
    label: type === 'domain' ? id : `@${id}`,
    kind: ACCOUNT_LABELS[type],
    field: 'account',
    value: `${type}:${id}`,
    accountType: type,
  };
}

function handleSuggestions(text: string): SearchSuggestion[] {
  if (!/^\S+$/.test(text)) return [];
  const handle = text.replace(/^@/, '');
  return ['github', 'huggingface'].flatMap((provider) => {
    const account = parseAccountFilter(`${provider}:${handle}`);
    return account ? [accountSuggestion(account)] : [];
  });
}

export function searchSuggestions(query: string): SearchSuggestion[] {
  const text = query.trim();
  if (!text) return [];
  const account = parseAccountSearch(text);
  if (account) return [accountSuggestion(account)];
  const suggestions: SearchSuggestion[] = [{ label: `Search for “${text}”`, kind: 'Text search', field: 'q', value: text }];
  if (/^@\S*$/.test(text)) return [...suggestions, ...handleSuggestions(text)];
  if (isKeyX(text as unknown)) {
    suggestions.push({ label: `${text.slice(0, 8)}…${text.slice(-4)}`, kind: 'Signer key', field: 'key', value: text });
    return suggestions;
  }
  const words = text.toLowerCase().split(/\s+/);
  const subjects = SUBJECT_GROUPS.flatMap((group) =>
    group.categories.flatMap(([code, label]) => {
      const candidates = [
        `${group.scheme}:${code}`.toLowerCase(),
        ...`${code} ${label} ${group.label}`.toLowerCase().split(/[\s,()]+/),
        ...code.toLowerCase().split(/[.-]/),
      ];
      return words.every((word) => candidates.some((candidate) => candidate.startsWith(word)))
        ? [{ label, kind: `Subject · ${code}`, field: 'subject' as const, value: `${group.scheme}:${code}` }]
        : [];
    }),
  ).slice(0, 5);
  suggestions.push(...subjects);
  // Domain-shaped subject codes deliberately offer both interpretations.
  if (/\.[a-z]{2,63}\.?$/i.test(text)) {
    const domain = parseAccountFilter(`domain:${text}`);
    if (domain) suggestions.push(accountSuggestion(domain));
  }
  suggestions.push(...handleSuggestions(text));
  if (Array.from(text).length <= 80) suggestions.push({ label: text, kind: 'Publisher', field: 'publisher', value: text });
  const tag = normalizeTag(text);
  if (Array.from(tag).length <= 64) suggestions.push({ label: tag, kind: 'Keyword', field: 'tag', value: tag });
  return suggestions;
}

const ICONS = {
  q: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  subject: '<path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4zM13 7a3 3 0 0 1 3-3h5v15h-4a4 4 0 0 0-4 2"/>',
  key: '<circle cx="8" cy="9" r="5"/><path d="m12 13 8 8m-4-4 3-3m-6 0 3-3"/>',
  publisher: '<circle cx="12" cy="8" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3"/>',
  tag: '<path d="M3 3h8l10 10-8 8L3 11Z"/><circle cx="7" cy="7" r="1"/>',
} as const;

/** Preserve repeated tags and omit the default date range from first-page form URLs. */
export function searchParams(form: HTMLFormElement): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of new FormData(form)) {
    if (typeof value === 'string' && value.trim()) params.append(key, value.trim());
  }
  if (params.get('range') === 'all') params.delete('range');
  const subject = params.get('subject');
  if (subject) {
    const colon = subject.indexOf(':');
    if (colon > 0) {
      params.set('scheme', subject.slice(0, colon));
      params.set('code', subject.slice(colon + 1));
      params.delete('subject');
    }
  }
  const tag = params.get('add_tag');
  if (tag) params.append('tag', tag.replace(/\s+/g, ' ').toLowerCase());
  params.delete('add_tag');
  const tags = [...new Set(params.getAll('tag'))].sort();
  params.delete('tag');
  for (const value of tags) params.append('tag', value);
  return params;
}

export function wireSearch(form: HTMLFormElement): void {
  const input = form.querySelector<HTMLInputElement>('#search');
  const suggestions = form.querySelector<HTMLElement>('#search-suggestions');
  if (!input || !suggestions) return;
  let active = -1;
  let options: HTMLAnchorElement[] = [];
  const select = (index: number): void => {
    active = index;
    options.forEach((option, i) => {
      option.setAttribute('aria-selected', String(i === active));
    });
    const option = options[active];
    if (option) input.setAttribute('aria-activedescendant', option.id);
    else input.removeAttribute('aria-activedescendant');
  };
  const hide = (): void => {
    suggestions.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    select(-1);
  };
  const render = (): void => {
    suggestions.replaceChildren();
    options = [];
    const current = searchParams(form);
    const tags = current.getAll('tag');
    const matches = searchSuggestions(input.value).filter(
      (match) => match.field !== 'tag' || (tags.length < 5 && !tags.includes(match.value)),
    );
    if (!matches.length) {
      hide();
      return;
    }
    for (const [index, match] of matches.entries()) {
      const params = new URLSearchParams(current);
      params.delete('q');
      if (match.field === 'q') {
        params.delete('sort');
        params.delete('range');
      }
      if (match.field === 'subject') {
        params.delete('scheme');
        params.delete('code');
      }
      if (match.field === 'tag') params.append('tag', match.value);
      else params.set(match.field, match.value);
      const option = document.createElement('a');
      option.id = `search-option-${index}`;
      option.className = `suggestion${match.field === 'q' ? ' suggestion-text' : ''}`;
      option.href = `/?${params}`;
      option.setAttribute('role', 'option');
      option.tabIndex = -1;
      option.setAttribute('aria-selected', 'false');
      if (match.field === 'account') {
        const icon = document.createElement('span');
        icon.className = `suggestion-icon affiliation-icon--${match.accountType}`;
        icon.setAttribute('aria-hidden', 'true');
        option.append(icon);
      } else {
        option.innerHTML = `<svg class="suggestion-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${ICONS[match.field]}</svg>`;
      }
      const label = document.createElement('span');
      label.className = 'suggestion-label';
      label.textContent = match.label;
      const kind = document.createElement('small');
      kind.textContent = match.kind;
      option.append(label, kind);
      // Keep DOM focus in the combobox until the selected link navigates.
      option.addEventListener('mousedown', (event) => event.preventDefault());
      options.push(option);
      suggestions.append(option);
    }
    select(-1);
    suggestions.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (suggestions.hidden) render();
      if (options.length) {
        select(event.key === 'ArrowDown' ? Math.min(active + 1, options.length - 1) : Math.max(active - 1, -1));
        options[active]?.scrollIntoView?.({ block: 'nearest' });
      }
    } else if (event.key === 'Enter' && !suggestions.hidden && active >= 0) {
      event.preventDefault();
      options[active]?.click();
    } else if (event.key === 'Escape') {
      if (!suggestions.hidden) event.preventDefault();
      hide();
    } else if (event.key === 'Tab') hide();
  });
  form.addEventListener('focusout', (event) => {
    const target = event.relatedTarget as Node | null;
    if (target !== input && (!target || !suggestions.contains(target))) hide();
  });
  document.addEventListener('click', (event) => {
    if (event.target !== input && !suggestions.contains(event.target as Node)) hide();
  });
}
