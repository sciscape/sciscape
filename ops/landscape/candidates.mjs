#!/usr/bin/env node
// Fetch every catalog publication admitted since the last Landscape issue, for the curator agents.
//
//   node ops/landscape/candidates.mjs --since 2026-11-11 [--until 2026-12-11] [--origin https://sciscape.io] [--out landscape-candidates]
//
// --since is the previous issue's covers.to (exclusive); omit it only for a first issue. Writes one JSONL file per
// primary category (id, title, abstract, keywords, categories, accepted_at, citing_publications) and prints counts.
// Landscape submissions (sciscape:landscape-submission) admitted in the same window go to submissions.jsonl, and the
// papers they nominate to nominated.jsonl, ranked by the number of distinct submitting accounts, with every reason.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
);
const origin = args.origin ?? 'https://sciscape.io';
const out = args.out ?? 'landscape-candidates';
const select = 'id,title,abstract,keywords,categories,accepted_at,citing_publications';
const day = (date, offset = 0) => new Date(Date.parse(`${date}T00:00:00Z`) + offset * 86_400_000).toISOString();
const SUBMISSION = '[{"scheme":"sciscape","code":"landscape-submission"}]';
const isSubmission = (row) => row.categories?.some((c) => c.scheme === 'sciscape' && c.code === 'landscape-submission');

async function catalog(view, query) {
  const response = await fetch(`${origin}/api/catalog/${view}?${query}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`catalog request failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function admitted(columns, extra = {}) {
  const rows = [];
  let cursor = null;
  for (;;) {
    const query = new URLSearchParams({ select: columns, order: 'accepted_at.desc,id.desc', limit: '1000', ...extra });
    const filters = [];
    if (args.since) filters.push(`accepted_at.gte.${day(args.since, 1)}`);
    if (args.until) filters.push(`accepted_at.lt.${day(args.until, 1)}`);
    if (cursor) filters.push(`or(accepted_at.lt.${cursor.at},and(accepted_at.eq.${cursor.at},id.lt.${cursor.id}))`);
    if (filters.length) query.set('and', `(${filters.join(',')})`);
    const page = await catalog('publications', query);
    rows.push(...page);
    if (page.length < 1000) break;
    const last = page.at(-1);
    cursor = { at: last.accepted_at, id: last.id };
  }
  return rows;
}

// Look up rows for many IDs in URL-sized batches.
async function byIds(view, column, ids, columns, order) {
  const rows = [];
  for (let i = 0; i < ids.length; i += 40) {
    const query = new URLSearchParams({ select: columns, [column]: `in.(${ids.slice(i, i + 40).join(',')})`, limit: '1000' });
    if (order) query.set('order', order);
    rows.push(...(await catalog(view, query)));
  }
  return rows;
}

const rows = (await admitted(select)).filter((row) => !isSubmission(row));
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

// A submitter is the first admission account, or the signing key when the publication has none.
const submitter = (row) => {
  const account = row.admission_accounts?.[0];
  return account ? `${account.type}:${account.id}` : `key:${row.public_key?.x ?? row.id}`;
};
const submissions = await admitted('id,title,abstract,accepted_at,admission_accounts,public_key,publisher_names', { categories: `cs.${SUBMISSION}` });
const citations = await byIds('citations', 'source_id', submissions.map((s) => s.id), 'source_id,position,target,relations,reason', 'source_id.asc,position.asc');
const digest = (target) => /^sci:sha256:([0-9a-f]{64})$/.exec(target)?.[1];
const superseded = new Set(citations.filter((c) => c.relations?.includes('supersedes')).map((c) => digest(c.target)));
const current = submissions.filter((s) => !superseded.has(s.id));
const nominations = new Map();
const records = current.map((s) => {
  const cited = citations.filter((c) => c.source_id === s.id && !c.relations?.includes('supersedes') && digest(c.target));
  const list = cited.map((c, index) => ({ id: digest(c.target), rank: index + 1, reason: c.reason ?? '' }));
  for (const n of list) {
    if (!nominations.has(n.id)) nominations.set(n.id, []);
    nominations.get(n.id).push({ submission: s.id, submitter: submitter(s), rank: n.rank, reason: n.reason });
  }
  return { id: s.id, title: s.title, abstract: s.abstract, accepted_at: s.accepted_at, submitter: submitter(s), publisher_names: s.publisher_names, nominations: list };
});
const papers = new Map(
  (await byIds('publications', 'id', [...nominations.keys()], select)).filter((p) => !isSubmission(p)).map((p) => [p.id, p]),
);
const inPeriod = new Set(rows.map((row) => row.id));
const nominated = [...nominations]
  .filter(([id]) => papers.has(id))
  .map(([id, list]) => ({ ...papers.get(id), in_period: inPeriod.has(id), submitters: new Set(list.map((n) => n.submitter)).size, nominations: list }))
  .sort((a, b) => b.submitters - a.submitters || Math.min(...a.nominations.map((n) => n.rank)) - Math.min(...b.nominations.map((n) => n.rank)));
writeFileSync(join(out, 'submissions.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));
writeFileSync(join(out, 'nominated.jsonl'), nominated.map((r) => `${JSON.stringify(r)}\n`).join(''));
console.log(`${records.length} Landscape submissions (${superseded.size} superseded) nominating ${nominated.length} papers`);
