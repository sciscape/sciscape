import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareLandscape, publisherName, validateEntries } from '../../scripts/prepare-landscape.mjs';

let root;
beforeEach(() => {
  vi.stubEnv('LANDSCAPE_CI_CATALOG', '0');
  vi.stubEnv('LANDSCAPE_CATALOG_PROJECT_REF', '');
  vi.stubEnv('LANDSCAPE_OFFLINE', '0');
  root = mkdtempSync(join(tmpdir(), 'prepare-landscape-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function fixture(source = 'throw new Error("publication code must not execute during preparation");') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' });
  const files = new Map(
    Object.entries({
      'README.md': '# Test issue\n',
      'sci.json': JSON.stringify({ title: 'Test issue', abstract: 'A test publication.' }),
      'files/issue.ts': source,
      'files/figures/detail/Chart.svg': '<svg>verified artwork</svg>',
      'files/extra.MTS': 'export const unused = 1;',
    }).map(([path, text]) => [path, Buffer.from(text)]),
  );
  const manifest = Buffer.from(
    JSON.stringify({
      schema: 'sci-publication/0.1',
      public_key: key,
      files: Object.fromEntries(
        [...files].map(([path, bytes]) => [
          path,
          {
            bytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          },
        ]),
      ),
    }),
  );
  const publicationId = createHash('sha256').update(manifest).digest('hex');
  const signature = sign(null, manifest, privateKey);
  const allFiles = new Map([...files, ['manifest.json', manifest], ['manifest.json.sig', signature]]);
  const account = { type: 'domain', id: 'publisher.example' };
  const row = {
    id: publicationId,
    public_key: key,
    publisher_names: [{ account, name: 'Test Publisher' }],
    current_accounts: [account],
    admission_accounts: [account],
    descriptors: ['https://archive.example/archive.json'],
  };
  const entry = { slugs: ['2026-11-11', '2026-11'], publicationId };
  const fetcher = vi.fn(async (url) => {
    if (url.startsWith('https://sciscape.io/api/catalog/publications?')) return Response.json([row]);
    if (url === row.descriptors[0])
      return Response.json({
        schema: 'sci-archive/0.1',
        entry_url: 'https://archive.example/{id}/{+path}',
      });
    const path = url.slice(`https://archive.example/${publicationId}/`.length);
    const bytes = allFiles.get(path);
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  });
  return { entry, row, fetcher, files, allFiles, manifest };
}

describe('Landscape build preparation', () => {
  it('downloads a signed bundle on a clean checkout, generates imports/identity and preserves exact nested files without executing source', async () => {
    const f = fixture();
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher });
    const generated = readFileSync(join(root, 'src/landscape/generated.ts'), 'utf8');
    expect(generated).toContain("from './issues/2026-11-11/files/issue.ts'");
    expect(generated).toContain('authorName: "Test Publisher"');
    expect(generated).toContain('slugs: ["2026-11-11","2026-11"]');
    expect(readFileSync(join(root, 'src/landscape/issues/2026-11-11/manifest.json'))).toEqual(f.manifest);
    expect(readFileSync(join(root, 'src/landscape/issues/2026-11-11/files/issue.ts'))).toEqual(f.files.get('files/issue.ts'));
    expect(readFileSync(join(root, 'public/landscape/2026-11-11/files/figures/detail/Chart.svg'))).toEqual(
      f.files.get('files/figures/detail/Chart.svg'),
    );
    expect(existsSync(join(root, 'public/landscape/2026-11-11/files/extra.MTS'))).toBe(false);
    expect(existsSync(join(root, 'public/landscape/2026-11-11/manifest.json'))).toBe(false);
  });

  it('reuses only verified cached bytes, refreshes the publisher name, and clears removed issues', async () => {
    const f = fixture();
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher });
    f.row.publisher_names[0].name = 'Updated Publisher';
    const source = join(root, 'src/landscape/issues/2026-11-11/files/issue.ts');
    const before = statSync(source);
    f.fetcher.mockClear();
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(statSync(source).ino).toBe(before.ino);
    expect(statSync(source).mtimeMs).toBe(before.mtimeMs);
    expect(readFileSync(join(root, 'src/landscape/generated.ts'), 'utf8')).toContain('Updated Publisher');
    await prepareLandscape({ root, entries: [], fetch: f.fetcher });
    expect(existsSync(join(root, 'public/landscape/2026-11-11'))).toBe(false);
    expect(existsSync(join(root, 'src/landscape/issues/2026-11-11'))).toBe(false);
  });

  it('supports explicitly offline builds but does not hide a normal catalog outage with stale identity', async () => {
    const f = fixture();
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher });
    const unavailable = vi.fn(async () => {
      throw new Error('offline');
    });
    await prepareLandscape({ root, entries: [f.entry], fetch: unavailable, offline: true });
    expect(unavailable).not.toHaveBeenCalled();
    await expect(prepareLandscape({ root, entries: [f.entry], fetch: unavailable, offline: false })).rejects.toThrow('offline');
  });

  it('uses only a matching CI catalog fixture while fetching and verifying uncached signed files', async () => {
    const f = fixture();
    const fixtures = join(root, 'tests/fixtures/landscape-catalog');
    mkdirSync(fixtures, { recursive: true });
    writeFileSync(join(fixtures, `${f.entry.publicationId}.json`), JSON.stringify(f.row));
    f.allFiles.set('files/figures/detail/Chart.svg', Buffer.from('tampered'));
    await expect(prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher, ciCatalog: true })).rejects.toThrow();
    expect(f.fetcher.mock.calls.map(([url]) => url)).toContain(f.row.descriptors[0]);
    expect(f.fetcher.mock.calls.some(([url]) => url.startsWith('https://sciscape.io/'))).toBe(false);

    const newIssue = fixture('export const marker = "new issue";');
    await expect(prepareLandscape({ root, entries: [newIssue.entry], fetch: newIssue.fetcher, ciCatalog: true })).resolves.toBeUndefined();
    expect(newIssue.fetcher.mock.calls[0][0]).toContain(`/api/catalog/publications?id=eq.${newIssue.entry.publicationId}`);
  });

  it('uses the live public catalog view for a production build and keeps its key off archive requests', async () => {
    const f = fixture();
    const catalogProjectRef = 'a'.repeat(20);
    f.fetcher.mockResolvedValueOnce(Response.json([f.row]));
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher, catalogProjectRef, catalogKey: 'test-key' });
    expect(f.fetcher).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(`https://${catalogProjectRef}.supabase.co/rest/v1/publications?id=eq.${f.entry.publicationId}`),
      expect.objectContaining({ headers: { apikey: 'test-key', 'Accept-Profile': 'sciscape_catalog_v1' }, redirect: 'error' }),
    );
    for (const [, options] of f.fetcher.mock.calls.slice(1)) expect(new Headers(options?.headers).has('apikey')).toBe(false);
  });

  it('rejects a corrupted cache instead of trusting the previous verification', async () => {
    const f = fixture();
    await prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher });
    writeFileSync(join(root, '.cache/landscape', `${f.entry.publicationId}.zip`), 'corrupted');
    await expect(prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher })).rejects.toThrow();
  });

  it.each(['identity', 'asset', 'dependency', 'missing'])(
    'fails closed on %s errors without replacing existing generated output',
    async (failure) => {
      const f = fixture(failure === 'dependency' ? 'import "unexpected-runtime-dependency";' : undefined);
      if (failure === 'identity') f.row.public_key = { ...f.row.public_key, x: 'different-key' };
      if (failure === 'asset') f.allFiles.set('files/figures/detail/Chart.svg', Buffer.from('tampered'));
      if (failure === 'missing') f.allFiles.delete('files/issue.ts');
      const existing = join(root, 'src/landscape/generated.ts');
      mkdirSync(join(root, 'src/landscape'), { recursive: true });
      writeFileSync(existing, 'previous deployment inputs');
      await expect(prepareLandscape({ root, entries: [f.entry], fetch: f.fetcher })).rejects.toThrow();
      expect(readFileSync(existing, 'utf8')).toBe('previous deployment inputs');
    },
  );
});

describe('Landscape registry and publisher resolution', () => {
  it('requires real date canonical slugs and unique aliases across every issue', () => {
    const { entry } = fixture();
    expect(() => validateEntries([entry])).not.toThrow();
    for (const slugs of [[], ['2026-02-30'], ['../outside'], ['2026-11-11', '2026-11-11'], ['2026-11-11', 'bad/path']]) {
      expect(() => validateEntries([{ ...entry, slugs }])).toThrow();
    }
    expect(() => validateEntries([entry, { ...entry, slugs: ['2026-11-12', '2026-11'] }])).toThrow();
    expect(() => validateEntries([{ ...entry, publicationId: '../bad' }])).toThrow();
  });

  it('ignores unrelated names, falls back to account/key, and rejects the wrong publication or signer', () => {
    const { row, entry } = fixture();
    const manifest = { publicKey: row.public_key };
    expect(publisherName(row, manifest, entry.publicationId)).toBe('Test Publisher');
    row.publisher_names = [{ account: { type: 'domain', id: 'other.example' }, name: 'Wrong Person' }];
    expect(publisherName(row, manifest, entry.publicationId)).toBe('domain:publisher.example');
    row.current_accounts = [];
    expect(publisherName(row, manifest, entry.publicationId)).toBe('domain:publisher.example');
    row.admission_accounts = [];
    expect(publisherName(row, manifest, entry.publicationId)).toBe(`Key ${row.public_key.x.slice(0, 12)}…`);
    expect(() => publisherName(row, manifest, 'a'.repeat(64))).toThrow();
    expect(() => publisherName({ ...row, public_key: { ...row.public_key, x: 'wrong' } }, manifest, entry.publicationId)).toThrow();
  });
});
