// Write an SCI publication draft for a Landscape issue from its module, so README, PDF and web edition share one source.
//
//   npx tsx ops/landscape/draft.mts <issue.ts> <assets dir> <meta.json> <out dir> [--supersedes <64 hex>] [--readme <README.md>]
//
// <assets dir> holds the files the module references (PDF from print_pdf.py, banner, card, cover.png); <meta.json> holds
// the reviewed title, abstract, categories, keywords and display items. The draft gets README.md from the module's
// markdown() or --readme, files/issue.ts plus the assets, and sci.json citations from citedPublications() (selections as `reviews`).
// Then: sci license <out>; sci check <out>; sci sign <out> --output campaign; sci publish ...; sci submit ...
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { supersedes: { type: 'string' }, readme: { type: 'string' } },
});
const [issuePath, assets, metaPath, out] = positionals;
const { supersedes } = values;
if (!issuePath || !assets || !metaPath || !out || positionals.length !== 4) {
  throw new Error('usage: draft.mts <issue.ts> <assets dir> <meta.json> <out dir> [--supersedes <id>] [--readme <README.md>]');
}

const module = await import(pathToFileURL(resolve(issuePath)).href);
if (!values.readme && typeof module.markdown !== 'function') {
  throw new Error('Issue has no markdown() export; pass --readme <README.md>.');
}
const readme = values.readme ? readFileSync(values.readme, 'utf8') : module.markdown({ siteUrl: 'https://sciscape.io' });
if (typeof readme !== 'string' || !readme.trim()) throw new Error('The issue README must contain nonblank Markdown.');

// Gather files before writing, preserving subdirectories and keeping the issue source authoritative.
function assetFiles(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) return assetFiles(join(directory, entry.name), path);
    if (!entry.isFile()) throw new Error(`Asset must be a regular file: ${path}`);
    if (/\.(?:[cm]?ts|tsx)$/i.test(path)) throw new Error(`Keep TypeScript source out of the assets directory: ${path}`);
    return [path];
  });
}
const files = assetFiles(assets);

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
mkdirSync(join(out, 'files'), { recursive: true });
writeFileSync(join(out, 'README.md'), readme);
copyFileSync(issuePath, join(out, 'files', 'issue.ts'));
for (const path of files) {
  const destination = join(out, 'files', path);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(assets, path), destination);
}
writeFileSync(join(out, 'sci.json'), `${JSON.stringify({ ...meta, citations }, null, 2)}\n`);
console.log(`${out}: README.md, files/issue.ts, ${files.length} assets, ${citations.length} citations`);
