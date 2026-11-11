/** Journal issues bundled with the Worker, newest first. Add an issue by adding its Markdown file here. */
import issue2026November from './2026-11.md';

export interface JournalIssue {
  /** URL segment under /journal/. */
  slug: string;
  title: string;
  /** Publication date, YYYY-MM-DD. */
  date: string;
  source: string;
}

export const ISSUES: readonly JournalIssue[] = [
  { slug: '2026-11', title: 'Issue 1 · November 2026', date: '2026-11-11', source: issue2026November },
];
