// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, signEd25519, verifyZipBundle } from '@sci/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reader } from '../../src/client/reader.ts';
import { DESCRIPTOR, mockNet, SITE, type TestBundle } from './bundle.ts';

// The conformance TSA is trusted only in this test; production keeps the FreeTSA anchor.
vi.mock('../../src/client/trust/freetsa.ts', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  return {
    FREETSA_CA_PEM: readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../supabase/tests/functions/fixtures/pki/root.pem'),
      'utf8',
    ),
  };
});

const fixture = (path: string) =>
  new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../supabase/tests/functions/fixtures', path)));
afterEach(() => vi.useRealTimers());

async function open(mode: 'reader' | 'publication', source: 'index' | 'archive', proof = 'one.tsr') {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-08T12:00:00Z'));
  const zip = fixture('minimal-baseline.zip');
  const verified = await verifyZipBundle(zip, { retain: () => true });
  const x = verified.manifest.publicKey.x;
  const bundle: TestBundle = {
    id: verified.manifest.digest,
    manifest: verified.manifest.bytes,
    signature: verified.signature,
    files: new Map(verified.files),
    zip,
    x,
  };
  const claim = new TextEncoder().encode(
    JSON.stringify({
      schema: 'sci-key-claim/0.1',
      public_key: verified.manifest.publicKey,
      account: { type: 'domain', id: 'lab.example' },
      expires: '2026-11-07T13:00:00Z',
      name: 'Test Publisher',
    }),
  );
  const seed = sha256(new TextEncoder().encode('SCI conformance fixtures: PUBLIC TEST KEY, NOT FOR PRODUCTION'));
  const signature = signEd25519(seed, claim);
  const proofUrl =
    source === 'index' ? `${SITE}/api/publications/${bundle.id}/timestamps` : `https://archive.test/p/${bundle.id}/manifest.json.sig.tsr`;
  const net = mockNet(bundle, {
    [`https://lab.example/.well-known/sci/keys/${x}.json`]: () => new Response(claim),
    [`https://lab.example/.well-known/sci/keys/${x}.json.sig`]: () => new Response(signature as Uint8Array<ArrayBuffer>),
    [proofUrl]: () => new Response(fixture(`timestamp/${proof}`)),
  });
  document.body.innerHTML = '<section id="reader-app"></section>';
  const app = document.querySelector<HTMLElement>('#reader-app');
  if (!app) throw new Error('Missing reader app');
  const reader = new Reader({ app, mode, origin: SITE, fetch: net.fetch });
  await reader.openOnline(bundle.id, [DESCRIPTOR]);
  await vi.waitFor(() => expect(app.querySelector('.evidence')?.textContent).toContain('Checked by your browser'));
  return app;
}

describe('browser timestamp-based affiliation', () => {
  it.each([
    ['publication', 'index'],
    ['reader', 'archive'],
  ] as const)('verifies %s affiliation using a real %s timestamp', async (mode, source) => {
    const app = await open(mode, source);
    const evidence = app.querySelector('.evidence');
    expect(evidence?.querySelector('bdi')?.textContent).toBe('Test Publisher');
    expect(evidence?.textContent).toContain('domain:lab.example: verified for this publication');
    expect(evidence?.textContent).toContain('Claim remains hosted. The verified publication timestamp');
    expect(evidence?.textContent).toContain('2026-11-07T13:00:00Z');
    expect(evidence?.textContent).toContain('Currently verified: none');
    expect(evidence?.textContent).not.toContain('domain:lab.example: not verified');
    expect([...(evidence?.querySelectorAll('.ok') ?? [])].some((node) => node.textContent?.includes('verified for this publication'))).toBe(
      true,
    );
  });

  it('does not verify affiliation with a timestamp for a different signature', async () => {
    const app = await open('publication', 'index', 'wrong-imprint.tsr');
    const evidence = app.querySelector('.evidence');
    expect(evidence?.textContent).toContain('Claim is still hosted, but no verified publication timestamp before its expiry is available');
    expect(evidence?.textContent).not.toContain('verified for this publication');
    expect(evidence?.querySelector('bdi')).toBeNull();
  });
});
