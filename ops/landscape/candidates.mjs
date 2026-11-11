#!/usr/bin/env node
// Fetch every catalog publication admitted since the last Landscape issue, for the curator agents.
//
//   node ops/landscape/candidates.mjs --since 2026-11-11 [--until 2026-12-11] [--origin https://sciscape.io] [--out landscape-candidates]
//
// --since is the previous issue's covers.to (exclusive); omit it only for a first issue. Writes one JSONL file per
// primary category (id, title, abstract, keywords, categories, accepted_at, citing_publications) and prints counts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
);
const origin = args.origin ?? 'https://sciscape.io';
const out = args.out ?? 'landscape-candidates';
const select = 'id,title,abstract,keywords,categories,accepted_at,citing_publications';
const day = (date, offset = 0) => new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString();

const rows = [];
let cursor = null;
for (;;) {
  const query = new URLSearchParams({ select, order: 'accepted_at.desc,id.desc', limit: '1000' });
  const filters = [];
  if (args.since) filters.push(`accepted_at.gte.${day(args.since, 1)}`);
  if (args.until) filters.push(`accepted_at.lt.${day(args.until, 1)}`);
  if (cursor) filters.push(`or(accepted_at.lt.${cursor.at},and(accepted_at.eq.${cursor.at},id.lt.${cursor.id}))`);
  if (filters.length) query.set('and', `(${filters.join(',')})`);
  const response = await fetch(`${origin}/api/catalog/publications?${query}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`catalog request failed: ${response.status} ${await response.text()}`);
  const page = await response.json();
  rows.push(...page);
  if (page.length < 1000) break;
  const last = page.at(-1);
  cursor = { at: last.accepted_at, id: last.id };
}

const groups = new Map();
for (const row of rows) {
  const primary = row.categories?.[0]?.code ?? 'uncategorized';
  if (!groups.has(primary)) groups.set(primary, []);
  groups.get(primary).push(row);
}
mkdirSync(out, { recursive: true });
for (const [code, list] of groups) {
  list.sort((a, b) => (b.citing_publications ?? 0) - (a.citing_publications ?? 0));
  writeFileSync(join(out, `${code.replace(/[^\w.-]/g, '_')}.jsonl`), `${list.map((row) => JSON.stringify(row)).join('\n')}\n`);
}
console.log(`${rows.length} publications admitted ${args.since ? `after ${args.since}` : 'so far'}${args.until ? ` up to ${args.until}` : ''}`);
for (const [code, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(list.length).padStart(6)}  ${code}`);
