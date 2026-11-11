/**
 * Prepared Landscape issues, newest first. Edit web/landscape.mjs to pin a reviewed publication.
 * Build preparation verifies the bundle and generates module imports and publisher credits.
 */
import type { LandscapeIssueModule } from './interface.ts';

export { ISSUES } from './generated.ts';

export interface LandscapeEntry {
  /** URL segment under /landscape/ and folder under issues/ and web/public/landscape/. */
  slug: string;
  /** Canonical slug first, followed by optional redirect aliases. */
  slugs: readonly string[];
  /** The verified publication digest (64 hex) the imported files belong to. */
  publicationId: string;
  /** Publisher display name resolved from the catalog for this bundle's signing key at build time. */
  authorName: string;
  module: LandscapeIssueModule;
}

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
