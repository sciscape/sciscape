import { type Account, parseAccountFilter } from '../shared/affiliations.ts';
import { type Supabase, UpstreamError } from '../supabase.ts';
import { affiliationLink } from './components.ts';
import { html, type SafeHtml } from './html.ts';

export interface Contributor {
  id: string;
  accounts: Account[];
  name: string | null;
}

const VISIBLE_CONTRIBUTORS = 8;

export async function loadContributors(sb: Supabase): Promise<Contributor[]> {
  return parseContributors(await sb.rpc('catalog_contributors'));
}

export function parseContributors(rows: unknown): Contributor[] {
  if (rows === null) throw new UpstreamError('Contributors snapshot is temporarily unavailable');
  if (!Array.isArray(rows)) throw new UpstreamError('Invalid contributors response');
  const groups = new Map<string, Contributor>();
  for (const row of rows) {
    const account = parseAccountFilter(`${row?.account?.type}:${row?.account?.id}`);
    const linked = row?.contributor == null ? null : parseAccountFilter(String(row.contributor));
    if (!account || (row.name !== null && typeof row.name !== 'string') || (row.contributor != null && !linked)) {
      throw new UpstreamError('Invalid contributor');
    }
    const accountId = `${account.type}:${account.id}`;
    const id = linked ? `${linked.type}:${linked.id}` : accountId;
    const group = groups.get(id);
    if (group) {
      if (!group.accounts.some((a) => a.type === account.type && a.id === account.id)) group.accounts.push(account);
      if (row.name && (!group.name || accountId === id)) group.name = row.name;
    } else {
      groups.set(id, { id, accounts: [account], name: row.name });
    }
  }
  const result = [...groups.values()];
  for (const group of result) group.accounts.sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`, 'en'));
  return result.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id, 'en') || a.id.localeCompare(b.id, 'en'));
}

function contributorList(contributors: Contributor[]): SafeHtml {
  return html`<ul class="contributor-list">${contributors.map(({ id, accounts, name }) => {
    const account = accounts[0];
    if (!account) throw new UpstreamError('Contributor has no accounts');
    const href = `/?${new URLSearchParams(accounts.length > 1 ? { contributor: id } : { account: `${account.type}:${account.id}` })}`;
    const label = name ? `Publications by ${name} (${account.id})` : `Publications by ${account.id}`;
    const profile = html`${accounts.map((account, i) => html`${i ? ', ' : ''}${affiliationLink(account)}`)}`;
    return html`<li>
<a class="contributor-name" href="${href}" rel="nofollow" aria-label="${label}" title="${label}"><bdi>${name || account.id}</bdi></a>
${name ? html`<span class="contributor-profile" title="${account.id}">(${profile})</span>` : html`<span class="contributor-profile contributor-profile-icon" title="${account.id}">${profile}</span>`}
</li>`;
  })}</ul>`;
}

/** Native disclosures keep the complete publisher list accessible without JavaScript. */
export function contributorsSection(contributors: Contributor[] | null, mobile = false): SafeHtml {
  const heading = html`Contributors${contributors === null ? '' : html` <span class="contributors-count">${contributors.length}</span>`}`;
  const content =
    contributors === null
      ? html`<p class="contributors-note">Contributors are temporarily unavailable.</p>`
      : contributors.length === 0
        ? html`<p class="contributors-note">Publish research to join the list.</p>`
        : html`${contributorList(contributors.slice(0, VISIBLE_CONTRIBUTORS))}${contributors.length > VISIBLE_CONTRIBUTORS ? html`<details class="contributors-more"><summary>All ${contributors.length} contributors</summary><div class="contributors-overflow">${contributorList(contributors.slice(VISIBLE_CONTRIBUTORS))}</div></details>` : ''}`;
  return mobile
    ? html`<details class="contributors contributors-mobile"><summary>${heading}</summary>${content}</details>`
    : html`<section class="contributors" id="contributors"><h2>${heading}</h2>${content}</section>`;
}
