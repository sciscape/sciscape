import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ISSUES } from '../../src/landscape/registry.ts';

const checker = fileURLToPath(new URL('../../scripts/check-landscape-module.mjs', import.meta.url));
const draft = fileURLToPath(new URL('../../../ops/landscape/draft.mts', import.meta.url));
let temp: string;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'landscape-tools-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

function check(source: string) {
  const file = join(temp, 'issue.ts');
  writeFileSync(file, source);
  return spawnSync(process.execPath, [checker, file], { encoding: 'utf8' });
}

describe('Landscape module dependency validation', () => {
  it('checks the dependency policy for every registered issue', () => {
    for (const entry of ISSUES) {
      const file = fileURLToPath(new URL(`../../src/landscape/issues/${entry.slug}/files/issue.ts`, import.meta.url));
      const result = spawnSync(process.execPath, [checker, file], { encoding: 'utf8' });
      expect(result.status, `${entry.slug}: ${result.stderr}`).toBe(0);
    }
  });

  it.each([
    "import type { LandscapeContext } from '../../../interface.ts';",
    'import type {\n  LandscapeContext,\n  LandscapeMetadata\n} from "../../../interface.ts";',
    "import /* types only */ type { LandscapeContext } from '../../../interface.ts';",
    "type Context = import('../../../interface.ts').LandscapeContext;",
    'const prose = "import( or require( in a quoted explanation"; // import("not-code")',
  ])('accepts erased type imports and inert text: %s', (source) => {
    const result = check(source);
    expect(result.status, result.stderr).toBe(0);
  });

  it.each([
    'const label = "hello"; import { html } from "elsewhere";',
    'const load = () => import /* dependency */ ("elsewhere");',
    'const load = () => require /* dependency */ ("elsewhere");',
    'const load = (require)("elsewhere");',
    'const load = require; load("elsewhere");',
    'export\n{ html }\nfrom "elsewhere";',
    'export * from "elsewhere";',
    'import html = require("elsewhere");',
    "import {} from '../../../interface.ts';",
    "import { type LandscapeContext } from '../../../interface.ts';",
    "import { type LandscapeContext, html } from '../../../interface.ts';",
    'import type { Context } from "elsewhere";',
    'type Context = import("elsewhere").Context;',
    'export function broken( {',
  ])('rejects executable or unsupported dependencies and invalid syntax: %s', (source) => {
    const result = check(source);
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).not.toBe('');
  });

  it('only parses source, even when top-level code would throw', () => {
    const result = check('throw new Error("MUST NOT RUN"); export const metadata = {};');
    expect(result.status, result.stderr).toBe(0);
  });
});

function prepareDraft(source: string, extraArgs: string[] = []) {
  const issue = join(temp, 'issue.ts');
  const assets = join(temp, 'assets');
  const meta = join(temp, 'meta.json');
  const out = join(temp, 'draft');
  writeFileSync(issue, source);
  mkdirSync(join(assets, 'figures', 'detail'), { recursive: true });
  writeFileSync(join(assets, 'figures', 'detail', 'chart.svg'), '<svg>nested figure</svg>');
  writeFileSync(meta, JSON.stringify({ title: 'Example issue' }));
  const args = ['--experimental-strip-types', draft, issue, assets, meta, out, ...extraArgs];
  return { issue, assets, out, run: () => spawnSync(process.execPath, args, { encoding: 'utf8' }) };
}

describe('Landscape draft creation', () => {
  it('generates a README and citations from the module and copies nested assets unchanged', () => {
    const id = 'a'.repeat(64);
    const source = `export const metadata = { title: 'Example issue' };
export function markdown({ siteUrl }: { siteUrl: string }) { return '# Issue\\n' + siteUrl; }
export function citedPublications() { return [{ id: '${id}', reviewed: 'Example field' }]; }`;
    const fixture = prepareDraft(source, ['--supersedes', 'b'.repeat(64)]);
    const result = fixture.run();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(fixture.out, 'README.md'), 'utf8')).toBe('# Issue\nhttps://sciscape.io');
    expect(readFileSync(join(fixture.out, 'files/issue.ts'), 'utf8')).toBe(source);
    expect(readFileSync(join(fixture.out, 'files/figures/detail/chart.svg'), 'utf8')).toBe('<svg>nested figure</svg>');
    expect(JSON.parse(readFileSync(join(fixture.out, 'sci.json'), 'utf8')).citations).toMatchObject([
      { target: `sci:sha256:${'b'.repeat(64)}`, relations: ['supersedes'] },
      { target: `sci:sha256:${id}`, relations: ['reviews'] },
    ]);
  });

  it('accepts an explicit README for a module without markdown()', () => {
    const readme = join(temp, 'supplied.md');
    writeFileSync(readme, '# Supplied issue\n');
    const fixture = prepareDraft('export const metadata = { title: "Example issue" };', ['--readme', readme]);
    const result = fixture.run();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(fixture.out, 'README.md'), 'utf8')).toBe('# Supplied issue\n');
  });

  it('prefers an explicit README without calling the optional generator', () => {
    const readme = join(temp, 'supplied.md');
    writeFileSync(readme, '# Supplied issue\n');
    const fixture = prepareDraft('export function markdown() { throw new Error("Must not be called"); }', ['--readme', readme]);
    const result = fixture.run();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(fixture.out, 'README.md'), 'utf8')).toBe('# Supplied issue\n');
  });

  it('explains how to supply a missing README before writing any output', () => {
    const fixture = prepareDraft('export const metadata = { title: "Example issue" };');
    const result = fixture.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('pass --readme <README.md>');
    expect(existsSync(fixture.out)).toBe(false);
  });

  it('refuses blank Markdown before writing any output', () => {
    const fixture = prepareDraft('export function markdown() { return "  "; }');
    const result = fixture.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('nonblank Markdown');
    expect(existsSync(fixture.out)).toBe(false);
  });

  it('does not allow assets to overwrite the selected issue source', () => {
    const fixture = prepareDraft('export function markdown() { return "# Issue"; }');
    writeFileSync(join(fixture.assets, 'issue.ts'), 'throw new Error("Wrong source");');
    const result = fixture.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Keep TypeScript source out of the assets directory');
    expect(existsSync(fixture.out)).toBe(false);
  });
});
