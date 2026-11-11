/** `GET /journal` and `GET /journal/{slug}`: curated issues on progress in the catalog. */
import { html } from '../html/html.ts';
import { renderJournal } from '../html/journal.ts';
import { page } from '../html/layout.ts';
import { ISSUES, type JournalIssue } from '../journal/issues.ts';

const rendered = new Map<string, ReturnType<typeof renderJournal>>();

/** The issue for a path segment; an empty segment is the newest issue. */
export function journalIssue(slug: string): JournalIssue | undefined {
  return slug === '' ? ISSUES[0] : ISSUES.find((issue) => issue.slug === slug);
}

export function journalPage(origin: string, assetVersion: string, issue: JournalIssue): string {
  let body = rendered.get(issue.slug);
  if (!body) {
    body = renderJournal(issue.source);
    rendered.set(issue.slug, body);
  }
  const others = ISSUES.filter((other) => other.slug !== issue.slug);
  return page({
    title: `${issue.title} · Sciscape Journal`,
    description: 'Fields making progress in the Sciscape catalog, selected publications, and guest essays on next steps.',
    canonical: `${origin}/journal/${issue.slug}`,
    page: 'docs',
    heading: html`<a class="header-title" href="/journal">Journal</a>`,
    assetVersion,
    body: html`<article id="content" class="docs journal">
<p class="journal-issue"><time datetime="${issue.date}">${issue.title}</time></p>
<div class="readme">${body}</div>
${
  others.length
    ? html`<nav class="journal-archive" aria-label="Other issues"><h2>Other issues</h2><ul>${others.map(
        (other) => html`<li><a href="/journal/${other.slug}">${other.title}</a></li>`,
      )}</ul></nav>`
    : ''
}
</article>`,
  });
}
