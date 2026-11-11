// Write an SCI publication draft for a Landscape issue from its module, so README, PDF and web edition share one source.
//
//   npx tsx ops/landscape/draft.mts <issue.ts> <assets dir> <meta.json> <out dir> [--supersedes <64 hex>]
//
// <assets dir> holds the files the module references (PDF from print_pdf.py, banner, card, cover.png); <meta.json> holds
// the reviewed title, abstract, categories, keywords and display items. The draft gets README.md from the module's
// markdown(), files/issue.ts plus the assets, and sci.json citations from citedPublications() (selections as `reviews`).
// Then: sci license <out>; sci check <out>; sci sign <out> --output campaign; sci publish ...; sci submit ...
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [issuePath, assets, metaPath, out] = process.argv.slice(2);
const supersedes = process.argv.includes('--supersedes') ? process.argv[process.argv.indexOf('--supersedes') + 1] : undefined;
if (!issuePath || !assets || !metaPath || !out) throw new Error('usage: draft.mts <issue.ts> <assets dir> <meta.json> <out dir> [--supersedes <id>]');

const module = await import(pathToFileURL(resolve(issuePath)).href);
mkdirSync(join(out, 'files'), { recursive: true });
writeFileSync(join(out, 'README.md'), module.markdown({ siteUrl: 'https://sciscape.io' }));
copyFileSync(issuePath, join(out, 'files', 'issue.ts'));
for (const name of readdirSync(assets)) copyFileSync(join(assets, name), join(out, 'files', name));

const cited: { id: string; reviewed: string | null }[] = module.citedPublications?.() ?? [];
const citations = [
  ...(supersedes ? [{ target: `sci:sha256:${supersedes}`, relations: ['supersedes'], reason: 'Corrected edition of this Landscape issue.' }] : []),
  ...cited.map(({ id, reviewed }) =>
    reviewed
      ? { target: `sci:sha256:${id}`, relations: ['reviews'], reason: `Selected and summarised in Landscape ${module.metadata.title} (${reviewed}).` }
      : { target: `sci:sha256:${id}`, reason: `Cited in Landscape ${module.metadata.title}.` },
  ),
];
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
writeFileSync(join(out, 'sci.json'), `${JSON.stringify({ ...meta, citations }, null, 2)}\n`);
console.log(`${out}: README.md, files/issue.ts, ${readdirSync(assets).length} assets, ${citations.length} citations`);
