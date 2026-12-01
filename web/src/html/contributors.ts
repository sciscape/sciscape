import { type Account, parseAccountFilter } from '../shared/affiliations.ts';
import { type Supabase, UpstreamError } from '../supabase.ts';
import { affiliationLink } from './components.ts';
import { html, type SafeHtml } from './html.ts';

export interface Contributor {
  id: string;
  accounts: Account[];
  name: string | null;
}

export async function loadContributors(sb: Supabase): Promise<Contributor[]> {
  const rows = await sb.rpc('catalog_contributors');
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
    const href = `/?${new URLSearchParams(accounts.length > 1 ? { contributor: id } : { account: `${accounts[0]?.type}:${accounts[0]?.id}` })}`;
    return html`<li>
<div class="contributor-identity">${name ? html`<span class="contributor-name"><bdi>${name}</bdi></span>` : ''}${accounts.map((account) => affiliationLink(account))}</div>
<a class="contributor-publications" href="${href}" rel="nofollow" aria-label="Publications by ${name || id}">Publications <span aria-hidden="true">↗</span></a>
</li>`;
  })}</ul>`;
}

/** Native disclosures keep the complete publisher list accessible without JavaScript. */
export function contributorsSection(contributors: Contributor[] | null, mobile = false): SafeHtml {
  const content =
    contributors === null
      ? html`<p class="contributors-note">Contributors are temporarily unavailable.</p>`
      : contributors.length === 0
        ? html`<p class="contributors-note">Publish research to join the list.</p>`
        : html`${contributorList(contributors.slice(0, 5))}${contributors.length > 5 ? html`<details class="contributors-more"><summary>All ${contributors.length} contributors</summary><div class="contributors-overflow">${contributorList(contributors.slice(5))}</div></details>` : ''}`;
  return mobile
    ? html`<details class="contributors contributors-mobile"><summary>Contributors${contributors?.length ? html` <span>(${contributors.length})</span>` : ''}</summary>${content}</details>`
    : html`<section class="contributors"><h2>Contributors</h2>${content}</section>`;
}
