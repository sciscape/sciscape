/** Landscape issues bundled with the Worker, newest first. Add an issue by adding its data module here. */
import { issue2026November } from './2026-11.ts';

export interface LandscapePick {
  /** Catalog publication ID (64 lowercase hex). */
  id: string;
  title: string;
  /** Publisher display name and account at the time the issue was written. */
  publisher: string;
  account: string;
  /** Catalog admission date, YYYY-MM-DD. */
  date: string;
  /** The main result in plain language. */
  result: string;
  why: string;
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
  totals: { publications: number; citations: number; swarms: number };
  intro: string[];
  fields: LandscapeField[];
  essaysIntro: string;
  /** Essay bodies are Markdown. */
  essays: { title: string; body: string }[];
  method: string;
}

export const ISSUES: readonly LandscapeIssue[] = [issue2026November];
