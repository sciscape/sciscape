import { type Account, parseAccountFilter } from '../shared/affiliations.ts';
import { type Supabase, UpstreamError } from '../supabase.ts';
import { affiliationLink } from './components.ts';
import { html, type SafeHtml } from './html.ts';

export interface Contributor {
  account: Account;
  name: string | null;
}

export async function loadContributors(sb: Supabase): Promise<Contributor[]> {
  const rows = await sb.rpc('catalog_contributors');
  if (!Array.isArray(rows)) throw new UpstreamError('Invalid contributors response');
  return rows.map((row) => {
    const account = parseAccountFilter(`${row?.account?.type}:${row?.account?.id}`);
    if (!account || (row.name !== null && typeof row.name !== 'string')) {
      throw new UpstreamError('Invalid contributor');
    }
    return { account, name: row.name };
  });
}

function contributorList(contributors: Contributor[]): SafeHtml {
  return html`<ul class="contributor-list">${contributors.map(({ account, name }) => {
    const href = `/?${new URLSearchParams({ account: `${account.type}:${account.id}` })}`;
    return html`<li>
<div class="contributor-identity">${name ? html`<span class="contributor-name"><bdi>${name}</bdi></span>` : ''}${affiliationLink(account)}</div>
<a class="contributor-publications" href="${href}" rel="nofollow" aria-label="Publications by ${name || account.id}">Publications <span aria-hidden="true">↗</span></a>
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
