/** `GET /landscape` and `GET /landscape/{slug}`: Landscape issues rendered by their reviewed modules under the site shell. */
import { html } from '../html/html.ts';
import { renderLandscapeMarkdown } from '../html/landscape.ts';
import { landscapeFigure } from '../html/landscape-figures.ts';
import { page } from '../html/layout.ts';
import { htmlResponse } from '../http.ts';
import type { LandscapeContext } from '../landscape/interface.ts';
import { ISSUES, issueAsset, issuePath, type LandscapeEntry } from '../landscape/registry.ts';

/** The issue for a path segment; an empty segment is the newest issue. */
export function landscapeIssue(slug: string): LandscapeEntry | undefined {
  return slug === '' ? ISSUES[0] : ISSUES.find((entry) => entry.slug === slug);
}

/** Values Sciscape supplies to an issue module. */
export function landscapeContext(entry: LandscapeEntry, section = ''): LandscapeContext {
  return {
    publicationId: entry.publicationId,
    authorName: entry.authorName,
    assetUrl: (path) => issueAsset(entry, path),
    issueUrl: (key) => issuePath(entry, key),
    section,
    html,
    markdown: renderLandscapeMarkdown,
    figure: landscapeFigure,
  };
}

export function landscapePage(origin: string, assetVersion: string, entry: LandscapeEntry, section = ''): string {
  const { metadata } = entry.module;
  const selected = metadata.sections.find((candidate) => candidate.key === section);
  const others = ISSUES.filter((other) => other !== entry);
  return page({
    title: `${selected ? `${selected.label} · ` : ''}Landscape ${metadata.title} · sciscape`,
    description: metadata.description,
    canonical: `${origin}/landscape/${entry.slug}`,
    noindex: Boolean(selected),
    page: 'landscape',
    heading: html`<a class="header-title" href="/landscape">Landscape</a>`,
    assetVersion,
    scripts: ['/assets/landscape.js'],
    body: html`${entry.module.renderIssue(landscapeContext(entry, selected ? section : ''))}
${
  others.length
    ? html`<nav class="landscape-archive" aria-label="Other issues"><h2>Other issues</h2><ul>${others.map(
        (other) => html`<li><a href="/landscape/${other.slug}">${other.module.metadata.title}</a></li>`,
      )}</ul></nav>`
    : ''
}`,
  });
}

/** Returns null for an unknown issue so the caller can fall through to the 404 page. */
export function landscapeRoute(url: URL, slug: string, origin: string, assetVersion: string): Response | null {
  const entry = landscapeIssue(slug);
  if (!entry) {
    const alias = ISSUES.find((candidate) => candidate.slugs.slice(1).includes(slug));
    return alias ? new Response(null, { status: 308, headers: { Location: `${origin}${issuePath(alias)}${url.search}` } }) : null;
  }
  return htmlResponse(landscapePage(origin, assetVersion, entry, url.searchParams.get('field') ?? ''), {
    cacheControl: 'public, max-age=300',
  });
}
