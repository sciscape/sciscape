// Build browser assets into public/assets/ and check that the Worker bundles.
//
//   node scripts/build.mjs                client assets + Worker bundle check (wrangler dry run)
//   node scripts/build.mjs --client-only  client assets only (used by wrangler's build hook)
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import pdfjs from 'pdfjs-dist/package.json' with { type: 'json' };
import { prepareLandscape } from './prepare-landscape.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'assets');
const clientOnly = process.argv.includes('--client-only');

await prepareLandscape();

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'licenses'), { recursive: true });

await esbuild.build({
  absWorkingDir: root,
  entryPoints: {
    agents: 'src/client/agents.ts',
    campaigns: 'src/client/campaigns.ts',
    'gaia-dr4': 'src/client/gaia-dr4.ts',
    home: 'src/client/home.ts',
    landscape: 'src/client/landscape.ts',
    reader: 'src/client/reader.ts',
    pdf: 'src/client/pdf.ts',
  },
  outdir: out,
  bundle: true,
  splitting: true,
  format: 'esm',
  target: ['es2022'],
  platform: 'browser',
  minify: true,
  sourcemap: false,
  legalComments: 'eof',
  chunkNames: 'chunks/[name]-[hash]',
  alias: { '@sci/core': './src/vendor/sci/sci.bundle.js' },
  logLevel: 'warning',
});

// Keep the renderer and its fonts out of the publication page and normal reader.
const paper = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/client/paper-worker.js'],
  outfile: join(root, 'public/paper-worker.js'),
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  loader: { '.woff': 'binary', '.svg': 'text' },
  minify: true,
  metafile: true,
  legalComments: 'eof',
  alias: { '@sci/core': './src/vendor/sci/sci.bundle.js' },
});
const packages = new Set();
for (const input of Object.keys(paper.metafile.inputs)) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (match) packages.add(match[1]);
}
for (const path of packages) {
  for (const name of readdirSync(join(root, path))) {
    if (/^(license|licence|notice|copying|ofl)([.-].*)?$/i.test(name)) {
      copyFileSync(join(root, path, name), join(out, 'licenses', `${path.replaceAll('/', '_')}-${name}`));
    }
  }
}

copyFileSync(join(root, 'src/client/style.css'), join(out, 'style.css'));
const pdfjsDist = join(root, 'node_modules/pdfjs-dist/legacy');
const pdfjsAssets = join(out, `pdfjs-${pdfjs.version}`);
mkdirSync(pdfjsAssets);
copyFileSync(join(pdfjsDist, 'build/pdf.worker.min.mjs'), join(pdfjsAssets, 'worker.js'));
copyFileSync(join(pdfjsDist, 'web/pdf_viewer.css'), join(pdfjsAssets, 'viewer.css'));
cpSync(join(pdfjsDist, 'web/images'), join(pdfjsAssets, 'images'), { recursive: true });
const katexDist = join(root, 'node_modules/katex/dist');
cpSync(join(katexDist, 'fonts'), join(out, 'katex/fonts'), { recursive: true });
copyFileSync(join(katexDist, 'katex.min.css'), join(out, 'katex/katex.min.css'));
const licenses = {
  'markdown-it.LICENSE.txt': 'src/client/vendor/markdown-it.LICENSE',
  'dompurify.LICENSE.txt': 'src/client/vendor/dompurify.LICENSE',
  'dompurify.LICENSE-MPL.txt': 'src/client/vendor/dompurify.LICENSE-MPL',
  'katex.LICENSE.txt': 'node_modules/katex/LICENSE',
  'pdfjs-dist.LICENSE.txt': 'node_modules/pdfjs-dist/LICENSE',
  'sci-core.LICENSE.txt': 'src/vendor/sci/LICENSE',
};
for (const [name, source] of Object.entries(licenses)) copyFileSync(join(root, source), join(out, 'licenses', name));

for (const name of ['home.js', 'reader.js', 'style.css']) {
  const size = statSync(join(out, name)).size;
  console.log(`public/assets/${name} ${(size / 1024).toFixed(1)} KiB`);
}

if (!clientOnly) {
  // Bundle the Worker exactly as deploy would, without uploading.
  const dist = join(root, '.wrangler', 'build-check');
  rmSync(dist, { recursive: true, force: true });
  execFileSync(join(root, 'node_modules', '.bin', 'wrangler'), ['deploy', '--dry-run', '--outdir', dist, '--env', 'production'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
}
