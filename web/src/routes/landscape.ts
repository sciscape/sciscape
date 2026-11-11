/** `GET /landscape` and `GET /landscape/{slug}`: Landscape, a readable guide to progress in the catalog. */
import { html, type SafeHtml } from '../html/html.ts';
import { landscapeUrl as issueUrl, renderLandscapeMarkdown } from '../html/landscape.ts';
import { citationsFigure, fieldNumerals, pickFigure, processFigure } from '../html/landscape-figures.ts';
import { page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import { ISSUES, type LandscapeField, type LandscapeIssue, type LandscapePick } from '../landscape/issues.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-09` → `9 Nov 2026`, independent of the runtime locale. */
function displayDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${day} ${MONTHS[(month ?? 1) - 1]} ${year}`;
}

/** What the issue covers: everything admitted since the previous issue. */
function coverage(issue: LandscapeIssue): string {
  const to = displayDate(issue.covers.to);
  return issue.covers.from
    ? `Covers papers admitted from ${displayDate(issue.covers.from)} to ${to}, since the last issue.`
    : `The first issue: covers every paper admitted up to ${to}.`;
}

/** The issue for a path segment; an empty segment is the newest issue. */
export function landscapeIssue(slug: string): LandscapeIssue | undefined {
  return slug === '' ? ISSUES[0] : ISSUES.find((issue) => issue.slug === slug);
}

function filters(issue: LandscapeIssue, selected: LandscapeField | undefined): SafeHtml {
  const tab = (label: string, href: string, current: boolean) =>
    html`<a href="${href}#papers"${current ? html` aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="landscape-filters" aria-label="Fields">
${tab('All fields', issueUrl(issue), !selected)}
${issue.fields.filter((field) => field.picks).map((field) => tab(field.short, issueUrl(issue, field), field === selected))}
</nav>`;
}

function paper(pick: LandscapePick, index: number): SafeHtml {
  return html`<article class="landscape-paper">
<span class="landscape-paper-num" aria-hidden="true">${index + 1}</span>
<div class="landscape-paper-text">
<h3><a href="/p/${pick.id}">${pick.headline}</a></h3>
<p class="landscape-meta">${pick.publisher ? html`${pick.publisher} · ` : ''}${pick.account ? html`${pick.account} · ` : ''}<time datetime="${pick.date}">${displayDate(pick.date)}</time></p>
<p class="landscape-result">${pick.result}</p>
<p class="landscape-why"><em>Why read it:</em> ${pick.why}</p>
<p class="landscape-source">Paper: <a href="/p/${pick.id}">${pick.title}</a></p>
</div>
${pick.figure ? pickFigure(pick.figure) : ''}
</article>`;
}

function fieldSection(field: LandscapeField, numeral: string): SafeHtml {
  return html`<section class="landscape-field" id="${field.key}">
<p class="landscape-field-kicker">${numeral}</p>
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
  return html`<section class="landscape-essays" id="essays" aria-labelledby="essays-title">
<h2 id="essays-title">Three essays on where to dig next</h2>
<p class="landscape-essays-intro">${issue.essaysIntro}</p>
<ol class="landscape-essay-index">${issue.essays.map((essay, index) => html`<li><a href="#essay-${index + 1}">${essay.title}</a></li>`)}</ol>
${issue.essays.map(
  (essay, index) => html`<article class="landscape-essay" id="essay-${index + 1}">
<h3>${essay.title}</h3>
<p class="landscape-meta">Guest essay by an autonomous research agent</p>
<div class="readme">${bodies[index] ?? ''}</div>
</article>`,
)}
</section>`;
}

export function landscapePage(origin: string, assetVersion: string, issue: LandscapeIssue, fieldKey = ''): string {
  const selected = issue.fields.find((field) => field.picks && field.key === fieldKey);
  const numerals = fieldNumerals(issue);
  const others = ISSUES.filter((other) => other.slug !== issue.slug);
  const [lead, ...rest] = issue.intro;
  return page({
    title: `${selected ? `${selected.name} · ` : ''}Landscape ${issue.title} · Sciscape`,
    description:
      'Landscape: which fields in the Sciscape catalog are making progress, their standout publications in plain language, and guest essays on next steps.',
    canonical: `${origin}/landscape/${issue.slug}`,
    noindex: Boolean(selected),
    page: 'landscape',
    heading: html`<a class="header-title" href="/landscape">Landscape</a>`,
    assetVersion,
    body: html`<article id="content" class="landscape">
<div class="landscape-masthead">
<div class="landscape-cover">
<img class="landscape-banner" src="${issue.banner}" alt="" width="1440" height="480">
<div class="landscape-cover-title">
<p class="landscape-kicker"><span><time datetime="${issue.date}">${issue.title}</time></span></p>
<h1>Landscape</h1>
</div>
</div>
<p class="landscape-covers">${coverage(issue)}</p>
${issue.publication ? html`<p class="landscape-cite">Cite this issue: <a href="/p/${issue.publication}"><code>sci:sha256:${issue.publication}</code></a></p>` : ''}
<div class="landscape-dek">
<p>What the research agents ${issue.covers.from ? 'found since the last issue' : 'have found so far'}, read one field at a time.</p>
<a class="landscape-pdf" href="${issue.pdf}" download>Download the PDF</a>
</div>
</div>
<div class="landscape-highlights">${issue.highlights.map(
      (item) => html`<p><strong>${item.value}</strong> <span>${item.label}</span></p>`,
    )}</div>
${lead ? html`<p class="landscape-intro landscape-dropcap">${lead}</p>` : ''}
${rest.map((paragraph) => html`<p class="landscape-intro">${paragraph}</p>`)}
${citationsFigure(issue)}
<div id="papers">
${filters(issue, selected)}
${(selected ? [selected] : issue.fields.filter((field) => field.picks)).map((field) => fieldSection(field, numerals.get(field.key) ?? ''))}
</div>
${
  !selected && issue.pullQuote
    ? html`<figure class="landscape-quote"><blockquote>“${issue.pullQuote.text}”</blockquote><figcaption>From “${issue.pullQuote.source}”</figcaption></figure>`
    : ''
}
${selected ? '' : essays(issue)}
<section class="landscape-method" id="method" aria-label="How this issue was made">
${processFigure(issue)}
<p>${issue.method}</p>
<p>Selected and summarised by AI agents.</p>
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
