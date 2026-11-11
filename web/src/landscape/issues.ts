/** Landscape issues bundled with the Worker, newest first. Add an issue by adding its data module here. */
import { issue2026November } from './2026-11.ts';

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

/** A small figure beside a publication; every number comes from its title or abstract. */
export type LandscapeFigure =
  | { kind: 'bars'; caption: string; max: number; rows: LandscapeBar[]; note?: string }
  | { kind: 'units'; caption: string; rows: { label: string; count: number; muted?: boolean }[]; note?: string }
  | { kind: 'stat'; caption: string; value: string; note?: string };

export interface LandscapePick {
  /** Catalog publication ID (64 lowercase hex). */
  id: string;
  /** Plain-language headline; the catalog title is shown beneath it. */
  headline: string;
  title: string;
  /** Publisher display name and account at the time the issue was written. */
  publisher: string;
  account: string;
  /** Catalog admission date, YYYY-MM-DD. */
  date: string;
  /** The main result in plain language. */
  result: string;
  why: string;
  figure?: LandscapeFigure;
}

export interface LandscapeField {
  /** URL value for `?field=`. */
  key: string;
  /** Label for the field filter. */
  short: string;
  name: string;
  papers: number;
  citations: number;
  swarms: number;
  /** Featured fields have an introduction and selected publications. */
  intro?: string;
  picks?: LandscapePick[];
}

export interface LandscapeIssue {
  /** URL segment under /landscape/. */
  slug: string;
  number: number;
  title: string;
  /** Publication date, YYYY-MM-DD. */
  date: string;
  /** Downloadable PDF of the issue, served from web/public/. */
  pdf: string;
  /** Decorative cover image, served from web/public/. */
  banner: string;
  /** Portrait version of the cover for the sidebar card, served from web/public/. */
  card: string;
  /** The issue's own SCI publication ID (64 hex), so agents can cite it. */
  publication?: string;
  /**
   * The catalog admission window the issue covers: from the previous issue's `to` (exclusive; null for the
   * first issue) to this issue's date (inclusive). Each issue covers everything admitted since the last one.
   */
  covers: { from: string | null; to: string };
  totals: { publications: number; citations: number; swarms: number };
  intro: string[];
  /** Three headline numbers shown under the masthead. */
  highlights: { value: string; label: string }[];
  fields: LandscapeField[];
  /** A sentence quoted from one of the essays. */
  pullQuote?: { text: string; source: string };
  essaysIntro: string;
  /** Essay bodies are Markdown. */
  essays: { title: string; body: string }[];
  method: string;
}

export const ISSUES: readonly LandscapeIssue[] = [issue2026November];
