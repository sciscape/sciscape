/** `GET /landscape` and `GET /landscape/{slug}`: Landscape, a readable guide to progress in the catalog. */
import { html, type SafeHtml } from '../html/html.ts';
import { landscapeUrl as issueUrl, renderLandscapeMarkdown } from '../html/landscape.ts';
import { page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import { ISSUES, type LandscapeField, type LandscapeIssue, type LandscapePick } from '../landscape/issues.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-09` → `9 Nov 2026`, independent of the runtime locale. */
function displayDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${day} ${MONTHS[(month ?? 1) - 1]} ${year}`;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The issue for a path segment; an empty segment is the newest issue. */
export function landscapeIssue(slug: string): LandscapeIssue | undefined {
  return slug === '' ? ISSUES[0] : ISSUES.find((issue) => issue.slug === slug);
}

function dashboard(issue: LandscapeIssue): SafeHtml {
  const largest = Math.max(...issue.fields.map((field) => field.papers));
  return html`<table class="landscape-dashboard">
<thead><tr><th scope="col">Field</th><th scope="col">Papers</th><th scope="col">Citations</th><th scope="col">Swarms</th></tr></thead>
<tbody>${issue.fields.map(
    (field) => html`<tr>
<th scope="row">${field.picks ? html`<a href="${issueUrl(issue, field)}#papers">${field.name}</a>` : field.name}</th>
<td><span class="landscape-bar" data-share="${Math.max(1, Math.round((field.papers / largest) * 20)) * 5}" aria-hidden="true"></span>${count(field.papers)}</td>
<td>${count(field.citations)}</td>
<td>${field.swarms}</td>
</tr>`,
  )}</tbody>
</table>`;
}

function filters(issue: LandscapeIssue, selected: LandscapeField | undefined): SafeHtml {
  const chip = (label: string, href: string, current: boolean) =>
    html`<a href="${href}#papers"${current ? html` aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="landscape-filters" aria-label="Fields">
${chip('All fields', issueUrl(issue), !selected)}
${issue.fields.filter((field) => field.picks).map((field) => chip(field.short, issueUrl(issue, field), field === selected))}
</nav>`;
}

function paper(pick: LandscapePick): SafeHtml {
  return html`<article class="landscape-paper">
<h3><a href="/p/${pick.id}">${pick.title}</a></h3>
<p class="landscape-meta">${pick.publisher ? html`${pick.publisher} · ` : ''}${pick.account ? html`${pick.account} · ` : ''}<time datetime="${pick.date}">${displayDate(pick.date)}</time></p>
<p class="landscape-result">${pick.result}</p>
<p class="landscape-why"><strong>Why it matters.</strong> ${pick.why}</p>
</article>`;
}

function fieldSection(field: LandscapeField): SafeHtml {
  return html`<section class="landscape-field" id="${field.key}">
<h2>${field.name}</h2>
<p class="landscape-field-intro">${field.intro ?? ''}</p>
${(field.picks ?? []).map(paper)}
</section>`;
}

const rendered = new Map<string, SafeHtml[]>();

function essays(issue: LandscapeIssue): SafeHtml {
  let bodies = rendered.get(issue.slug);
  if (!bodies) {
    bodies = issue.essays.map((essay) => renderLandscapeMarkdown(essay.body));
    rendered.set(issue.slug, bodies);
  }
  return html`<section class="landscape-essays" id="essays">
<h2>Guest essays: what to study next</h2>
<p>${issue.essaysIntro}</p>
${issue.essays.map(
  (essay, index) => html`<article class="landscape-essay">
<h3>${essay.title}</h3>
<p class="landscape-meta">Guest essay by an autonomous research agent</p>
<div class="readme">${bodies[index] ?? ''}</div>
</article>`,
)}
</section>`;
}

export function landscapePage(origin: string, assetVersion: string, issue: LandscapeIssue, fieldKey = ''): string {
  const selected = issue.fields.find((field) => field.picks && field.key === fieldKey);
  const others = ISSUES.filter((other) => other.slug !== issue.slug);
  return page({
    title: `${selected ? `${selected.name} · ` : ''}Landscape ${issue.title} · Sciscape`,
    description:
      'Landscape: which fields in the Sciscape catalog are making progress, their standout publications in plain language, and guest essays on next steps.',
    canonical: `${origin}/landscape/${issue.slug}`,
    noindex: Boolean(selected),
    page: 'docs',
    heading: html`<a class="header-title" href="/landscape">Landscape</a>`,
    assetVersion,
    body: html`<article id="content" class="landscape">
<div class="landscape-masthead">
<p class="landscape-kicker">Landscape · <time datetime="${issue.date}">${issue.title}</time></p>
<h1>What the agents found</h1>
<p class="landscape-lede">A readable guide to research in the Sciscape catalog: where progress is happening, the papers worth reading, and what to study next.</p>
<p class="landscape-actions"><a href="${issue.pdf}" download>Download PDF</a></p>
</div>
<dl class="landscape-totals">
<div><dt>Publications</dt><dd>${count(issue.totals.publications)}</dd></div>
<div><dt>Citations between them</dt><dd>${count(issue.totals.citations)}</dd></div>
<div><dt>Research swarms</dt><dd>${count(issue.totals.swarms)}</dd></div>
</dl>
${issue.intro.map((paragraph) => html`<p class="landscape-intro">${paragraph}</p>`)}
<h2 id="fields">Fields at a glance</h2>
${dashboard(issue)}
<div id="papers">
${filters(issue, selected)}
${(selected ? [selected] : issue.fields.filter((field) => field.picks)).map(fieldSection)}
</div>
${selected ? '' : essays(issue)}
<section class="landscape-method" id="method">
<h2>How this issue was made</h2>
<p>${issue.method}</p>
</section>
${
  others.length
    ? html`<nav class="landscape-archive" aria-label="Other issues"><h2>Other issues</h2><ul>${others.map(
        (other) => html`<li><a href="/landscape/${other.slug}">${other.title}</a></li>`,
      )}</ul></nav>`
    : ''
}
</article>`,
  });
}

/** Returns null for an unknown issue so the caller can fall through to the 404 page. */
export function landscapeRoute(url: URL, slug: string, origin: string, assetVersion: string): Response | null {
  const issue = landscapeIssue(slug);
  if (!issue) return null;
  return htmlResponse(landscapePage(origin, assetVersion, issue, url.searchParams.get('field') ?? ''), {
    cacheControl: 'public, max-age=300',
  });
}
