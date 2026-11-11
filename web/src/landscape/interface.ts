/**
 * The interface between Sciscape and a Landscape issue module.
 *
 * Each issue is a signed SCI publication whose `files/issue.ts` exports `metadata` and `renderIssue`. Sciscape imports the
 * verified bundle at build time (`scripts/prepare-landscape.mjs`), compiles the module after review, and renders it under
 * the site shell. Modules may only `import type` from this file (path `../../../interface.ts` from
 * `issues/<slug>/files/issue.ts`); everything else they need arrives in `LandscapeContext`.
 */
import type { html, SafeHtml } from '../html/html.ts';

/** One row of a bar figure. With `low`, the bar is solid to `low` and lighter from `low` to `value` (a range). */
export interface LandscapeBar {
  label: string;
  value: number;
  low?: number;
  /** The number as printed, e.g. `31–77%`. */
  display: string;
  /** Reference values (as published, chance) are drawn in a lighter colour. */
  muted?: boolean;
}

/** A small figure drawn by Sciscape's shared helper (`context.figure`). */
export type LandscapeFigure =
  | { kind: 'bars'; caption: string; max: number; rows: LandscapeBar[]; note?: string }
  | { kind: 'units'; caption: string; rows: { label: string; count: number; muted?: boolean }[]; note?: string }
  | { kind: 'stat'; caption: string; value: string; note?: string };

/** What Sciscape reads without rendering: navigation, previews, and asset paths inside the bundle. */
export interface LandscapeMetadata {
  /** e.g. `Issue 1 · November 2026`. */
  title: string;
  /** Publication date, YYYY-MM-DD. */
  date: string;
  /** One sentence for previews and the page description. */
  description: string;
  /**
   * The catalog admission window: from the previous issue's `to` (exclusive; null for the first issue) to this
   * issue's date (inclusive). Each issue covers everything admitted since the last one.
   */
  covers: { from: string | null; to: string };
  /** Bundle paths (`files/...`) of the downloadable PDF, the page banner, and the portrait sidebar art. */
  pdf: string;
  banner: string;
  card: string;
  /** Sections a reader can filter to with `?field=<key>`, in page order. */
  sections: { key: string; label: string }[];
}

/** Values and helpers Sciscape supplies at render time; nothing here is hard-coded in the signed module. */
export interface LandscapeContext {
  /** The issue's verified publication digest (64 hex), for `/p/<id>` links and citations. */
  publicationId: string;
  /** Publisher name resolved from the catalog's account associations for the verified signing key. */
  authorName: string;
  /** Maps a verified bundle path (`files/...`) to its URL on this site. */
  assetUrl(path: string): string;
  /** URL of this issue, optionally filtered to one section. */
  issueUrl(section?: string): string;
  /** The requested section key (`?field=`), or `''`; unknown keys are the module's to ignore. */
  section: string;
  /** Escaping HTML template tag. Every dynamic value must go through it. */
  html: typeof html;
  /** Renders Markdown with raw HTML shown as text, no images, and external links marked. */
  markdown(source: string): SafeHtml;
  /** Draws a small figure as server-rendered SVG (no inline styles). */
  figure(figure: LandscapeFigure): SafeHtml;
}

/** A Landscape issue module (`files/issue.ts`). */
export interface LandscapeIssueModule {
  metadata: LandscapeMetadata;
  renderIssue(context: LandscapeContext): SafeHtml;
  /** Optional: generate README.md from the issue content. Otherwise pass --readme to the draft tool. */
  markdown?(options: { siteUrl: string }): string;
}
