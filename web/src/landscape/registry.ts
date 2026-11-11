/**
 * Landscape issues served by this Worker, newest first. Each entry pins a reviewed, imported publication
 * (`ops/landscape/import.py`) and its compiled module. Sciscape owns the shell, routing and asset serving;
 * the module renders the issue body.
 */
import type { LandscapeIssueModule } from './interface.ts';
import * as issue2026November from './issues/2026-11/files/issue.ts';

export interface LandscapeEntry {
  /** URL segment under /landscape/ and folder under issues/ and web/public/landscape/. */
  slug: string;
  /** The verified publication digest (64 hex) the imported files belong to. */
  publicationId: string;
  /** Reviewed publisher credit. */
  authorName: string;
  module: LandscapeIssueModule;
}

export const ISSUES: readonly LandscapeEntry[] = [
  {
    slug: '2026-11',
    publicationId: '77f0d15844510af18ec1760ddda42da005f04b1ad11562349324dc042ad772a6',
    authorName: 'Claire Wang',
    module: issue2026November,
  },
];

/** Site URL of a verified bundle file. Only `files/...` paths are served, from web/public/landscape/<slug>/. */
export function issueAsset(entry: LandscapeEntry, path: string): string {
  const parts = path.split('/');
  if (
    parts.length < 2 ||
    parts[0] !== 'files' ||
    parts.slice(1).some((part) => !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..') ||
    /\.(?:[cm]?ts|tsx)$/i.test(path)
  ) {
    throw new Error(`not a servable issue asset: ${path}`);
  }
  return `/landscape/${entry.slug}/${path}`;
}

/** Site path of an issue, optionally filtered to one section. */
export function issuePath(entry: LandscapeEntry, section?: string): string {
  return `/landscape/${entry.slug}${section ? `?field=${encodeURIComponent(section)}` : ''}`;
}
