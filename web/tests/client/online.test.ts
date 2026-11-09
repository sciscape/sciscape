import { publicJwkFromSeed, signEd25519, type TimestampProof } from '@sci/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkAssociation, type TimestampCheck } from '../../src/client/online.ts';

const seed = new Uint8Array(32).fill(7);
const key = publicJwkFromSeed(seed);
const account = { type: 'domain', id: 'lab.example' };
const notRevoked = { status: 'none_known' } as const;
const expires = '2026-11-07T13:00:00Z';

function hostedClaim(expiry = expires, overrides: Record<string, unknown> = {}) {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ schema: 'sci-key-claim/0.1', public_key: key, account, expires: expiry, name: 'Test Publisher', ...overrides }),
  );
  const signature = signEd25519(seed, bytes);
  const fetch = vi.fn(async (url: string) => {
    const body = url.endsWith('.sig') ? signature : bytes;
    return new Response(body as Uint8Array<ArrayBuffer>);
  });
  return { fetch, bytes, signature };
}

function timestamps(time: string, result: TimestampProof['result'] = 'verified'): TimestampCheck[] {
  return [
    {
      source: 'archive',
      result: { outcome: 'valid', framing: 'complete', stopOffset: 1, proofs: [{ offset: 0, bytes: 1, result, genTime: time }] },
    },
  ];
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-08T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('hosted claims for timestamped publications', () => {
  it('keeps current verification independent of timestamp availability', async () => {
    const { fetch } = hostedClaim('2027-02-07T00:00:00Z');
    const result = await checkAssociation(account, key.x, fetch, notRevoked);
    expect(result).toMatchObject({ verified: true, name: 'Test Publisher' });
    expect(result).not.toHaveProperty('publicationTimestamp');
  });

  it.each(['index', 'archive'] as const)('accepts a hosted expired claim with a verified %s proof', async (source) => {
    const { fetch } = hostedClaim();
    const checks = timestamps('2026-11-07T12:00:00Z').map((check) => ({ ...check, source }));
    expect(await checkAssociation(account, key.x, fetch, notRevoked, checks)).toMatchObject({
      verified: true,
      name: 'Test Publisher',
      expires,
      publicationTimestamp: '2026-11-07T12:00:00Z',
    });
  });

  it.each(['invalid', 'untrusted', 'incomplete'] as const)('never uses a %s proof', async (status) => {
    const { fetch } = hostedClaim();
    expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps('2026-11-07T12:00:00Z', status))).toMatchObject({
      verified: false,
      issue: { code: 'claim.expired' },
    });
  });

  it('distinguishes a hosted expired claim without proof from a missing claim', async () => {
    const { fetch } = hostedClaim();
    expect(await checkAssociation(account, key.x, fetch, notRevoked)).toMatchObject({
      verified: false,
      issue: { message: expect.stringContaining('Claim is still hosted, but no verified publication timestamp') },
    });
    const missing = vi.fn(async () => new Response(null, { status: 404 }));
    expect(await checkAssociation(account, key.x, missing, notRevoked, timestamps('2026-11-07T12:00:00Z'))).toMatchObject({
      verified: false,
      issue: { code: 'claim.not_found' },
    });
  });

  it.each(['2026-11-07T13:00:00Z', '2026-11-07T13:00:01Z'])('rejects a timestamp at or after expiry: %s', async (time) => {
    const { fetch } = hostedClaim();
    expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps(time))).toMatchObject({ verified: false });
  });

  it('does not round a timestamp before expiry at sub-millisecond boundaries', async () => {
    const { fetch } = hostedClaim('2026-11-07T13:00:00.0005Z');
    for (const fraction of ['0005', '0006']) {
      expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps(`2026-11-07T13:00:00.${fraction}Z`))).toMatchObject({
        verified: false,
      });
    }
    expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps('2026-11-07T13:00:00.0004Z'))).toMatchObject({
      verified: true,
    });
  });

  it('uses the earliest verified proof and ignores older untrusted proofs', async () => {
    const { fetch } = hostedClaim();
    const checks = [
      ...timestamps('2026-11-07T10:00:00Z', 'untrusted'),
      ...timestamps('2026-11-07T14:00:00Z'),
      ...timestamps('2026-11-07T12:00:00Z'),
    ];
    expect(await checkAssociation(account, key.x, fetch, notRevoked, checks)).toMatchObject({
      verified: true,
      publicationTimestamp: '2026-11-07T12:00:00Z',
    });
  });

  it('rejects a bad signature and an account mismatch even with a qualifying proof', async () => {
    const { fetch, signature } = hostedClaim();
    signature[0] = (signature[0] ?? 0) ^ 1;
    expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps('2026-11-07T12:00:00Z'))).toMatchObject({
      verified: false,
    });
    const mismatch = hostedClaim(expires, { account: { type: 'domain', id: 'other.example' } });
    expect(await checkAssociation(account, key.x, mismatch.fetch, notRevoked, timestamps('2026-11-07T12:00:00Z'))).toMatchObject({
      verified: false,
      issue: { code: 'claim.account_mismatch' },
    });
  });

  it('does not use a claim that disappears during the timestamp recheck', async () => {
    const { fetch } = hostedClaim();
    const original = fetch.getMockImplementation();
    if (!original) throw new Error('Missing test fetch');
    fetch.mockImplementation(async (url) => (fetch.mock.calls.length > 2 ? new Response(null, { status: 404 }) : original(url)));
    expect(await checkAssociation(account, key.x, fetch, notRevoked, timestamps('2026-11-07T12:00:00Z'))).toMatchObject({
      verified: false,
      issue: { code: 'claim.not_found' },
    });
  });

  it('never verifies a revoked key or a failed revocation lookup', async () => {
    const { fetch } = hostedClaim();
    expect(await checkAssociation(account, key.x, fetch, { status: 'revoked' }, timestamps('2026-11-07T12:00:00Z'))).toMatchObject({
      verified: false,
      issue: { code: 'claim.key_revoked' },
    });
    expect(
      await checkAssociation(
        account,
        key.x,
        fetch,
        {
          status: 'error',
          issue: { code: 'transport.fetch_failed', outcome: 'incomplete', requirement: '§6.7', message: 'Network unavailable' },
        },
        timestamps('2026-11-07T12:00:00Z'),
      ),
    ).toMatchObject({ verified: false, issue: { outcome: 'incomplete' } });
    expect(fetch).not.toHaveBeenCalled();
  });
});
