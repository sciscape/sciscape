import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const helper = fileURLToPath(new URL('../../../ops/campaigns/sign.mjs', import.meta.url));
it('signs exact public campaign bytes with the selected key and refuses to overwrite a saved update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'campaign-sign-'));
  try {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    const key = join(dir, 'key.pem');
    const draft = join(dir, 'draft.json');
    const output = join(dir, 'update');
    writeFileSync(key, pem, { mode: 0o600 });
    writeFileSync(
      draft,
      JSON.stringify({
        slug: 'test',
        revision: 1,
        title: 'Test',
        question: 'A question?',
        summary: 'No results yet.',
        status: 'active',
        main_result: 'No findings yet.',
        tree: { nodes: [{ id: 'root', parent: null, title: 'Question', scope: 'Defined scope.', status: 'unexplored', publications: [] }] },
        publications: [],
      }),
    );
    const args = [helper, '--key', key, '--input', draft, '--output', output];
    execFileSync(process.execPath, args);
    const bytes = readFileSync(join(output, 'campaign.json'));
    const signature = readFileSync(join(output, 'campaign.json.sig'));
    expect(verify(null, bytes, publicKey, signature)).toBe(true);
    expect(JSON.parse(bytes.toString())).toMatchObject({
      schema: 'sciscape-campaign/0.1',
      main_result: 'No findings yet.',
      tree: { nodes: [{ id: 'root' }] },
      public_key: publicKey.export({ format: 'jwk' }),
    });
    expect(bytes.toString()).not.toContain('PRIVATE KEY');
    expect(readFileSync(key, 'utf8')).toBe(pem);
    expect(() => execFileSync(process.execPath, args, { stdio: 'pipe' })).toThrow();
    expect(readFileSync(join(output, 'campaign.json'))).toEqual(bytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
