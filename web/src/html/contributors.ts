import { type Account, parseAccountFilter } from '../shared/affiliations.ts';
import { type Supabase, UpstreamError } from '../supabase.ts';
import { affiliationLink } from './components.ts';
import { html, type SafeHtml } from './html.ts';

export interface Contributor {
  account: Account;
  name: string | null;
}

const VISIBLE_CONTRIBUTORS = 8;

export async function loadContributors(sb: Supabase): Promise<Contributor[]> {
  return parseContributors(await sb.rpc('catalog_contributors'));
}

export function parseContributors(rows: unknown): Contributor[] {
  if (rows === null) throw new UpstreamError('Contributors snapshot is temporarily unavailable');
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
    const label = name ? `Publications by ${name} (${account.id})` : `Publications by ${account.id}`;
    const profile = affiliationLink(account);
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
