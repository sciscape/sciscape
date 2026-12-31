/**
 * A front-page digest of the newest Landscape issue, read from the issue's own Markdown edition: its findings, the
 * Gaia DR4 scorecard and the campaign phases its editors assigned. Missing or unexpected Markdown gives an empty digest.
 */
import { ISSUES, type LandscapeEntry } from '../landscape/registry.ts';

export interface DigestFinding {
  section: string;
  headline: string;
  id: string;
}

export interface DigestCampaign {
  name: string;
  phase: string;
  changed: string;
  open: string;
  /** The test the editors say would settle what is left, with the outcome each answer predicts. */
  test: string;
  outcomes: { if: string; expect: string }[];
  id: string;
}

export interface LandscapeDigest {
  entry: LandscapeEntry;
  /** Numbered findings, in issue order, grouped under their section. */
  findings: DigestFinding[];
  /** Sealed-prediction outcomes from the scorecard table. */
  scorecard: { held: number; mixed: number; failed: number; unscored: number };
  campaigns: DigestCampaign[];
  /** Every paper the issue cites, for "In Landscape" labels. */
  cited: ReadonlySet<string>;
}

const PAPER_LINK = /\/p\/([0-9a-f]{64})\b/;
const SITE = 'https://sciscape.io';
let memo: LandscapeDigest | null | undefined;

function clean(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
}

export function parseLandscapeMarkdown(entry: LandscapeEntry, markdown: string, cited: string[]): LandscapeDigest {
  const findings: DigestFinding[] = [];
  const campaigns: DigestCampaign[] = [];
  const scorecard = { held: 0, mixed: 0, failed: 0, unscored: 0 };
  let section = '';
  let block: { kind: 'finding' | 'campaign'; head: string; phase?: string; lines: string[] } | null = null;
  const flush = () => {
    if (!block) return;
    const body = block.lines.join('\n');
    const id = PAPER_LINK.exec(body)?.[1];
    if (id && block.kind === 'finding') findings.push({ section, headline: block.head, id });
    if (id && block.kind === 'campaign' && block.phase) {
      const field = (name: string) => clean(new RegExp(`\\*\\*${name}\\.\\*\\*\\s*(.+)`).exec(body)?.[1] ?? '');
      const outcomes = [...body.matchAll(/^- If (.+?): (.+)$/gm)].map((m) => ({ if: clean(m[1] ?? ''), expect: clean(m[2] ?? '') }));
      campaigns.push({
        name: block.head,
        phase: block.phase,
        changed: field('What changed'),
        open: field('Still open'),
        test: field('Deciding test'),
        outcomes,
        id,
      });
    }
    block = null;
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      flush();
      section = line.slice(3).trim();
    } else if (line.startsWith('### ')) {
      flush();
      const head = line.slice(4).trim();
      const numbered = /^\d+\.\s+(.+)$/.exec(head);
      const phased = /^(.+?)\s+\((converging|progress|sprawling|stalled|abandoned)\)$/.exec(head);
      if (numbered?.[1]) block = { kind: 'finding', head: numbered[1], lines: [] };
      else if (section === 'Campaign updates' && phased?.[1] && phased[2])
        block = { kind: 'campaign', head: phased[1], phase: phased[2], lines: [] };
    } else if (block) {
      block.lines.push(line);
    } else if (line.startsWith('| [')) {
      const outcome = line.split('|')[3]?.trim() ?? '';
      if (outcome.startsWith('Held')) scorecard.held++;
      else if (outcome.startsWith('Mixed')) scorecard.mixed++;
      else if (outcome.startsWith('Failed')) scorecard.failed++;
      else if (outcome.startsWith('Not')) scorecard.unscored++;
    }
  }
  flush();
  return { entry, findings, scorecard, campaigns, cited: new Set(cited) };
}

/** The newest issue's digest, computed once per isolate. */
export function landscapeDigest(): LandscapeDigest | null {
  if (memo !== undefined) return memo;
  const entry = ISSUES[0];
  const module = entry?.module as (LandscapeEntry['module'] & { citedPublications?: () => { id: string }[] }) | undefined;
  try {
    memo =
      entry && module?.markdown
        ? parseLandscapeMarkdown(
            entry,
            module.markdown({ siteUrl: SITE }),
            (module.citedPublications?.() ?? []).map((p) => p.id),
          )
        : null;
  } catch {
    memo = null;
  }
  return memo;
}

/** What the newest issue's editors wrote about one campaign, if they covered it. */
export function landscapeCampaign(id: string): { campaign: DigestCampaign; digest: LandscapeDigest } | null {
  const digest = landscapeDigest();
  const campaign = digest?.campaigns.find((c) => c.id === id);
  return digest && campaign ? { campaign, digest } : null;
}
