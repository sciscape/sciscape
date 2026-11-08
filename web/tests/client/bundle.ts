/** Build signed test bundles with the SCI library (deterministic test key). */
import { buildCanonicalZip, publicJwkFromSeed, sha256Hex, signEd25519 } from '@sci/core';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** 1×1 PNG. */
export const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

export interface TestBundle {
  id: string;
  manifest: Uint8Array;
  signature: Uint8Array;
  files: Map<string, Uint8Array>;
  zip: Uint8Array;
  x: string;
}

export function makeBundle(options: {
  readme: string;
  sci: Record<string, unknown>;
  files?: Record<string, Uint8Array>;
  license?: string;
}): TestBundle {
  const seed = new Uint8Array(32).fill(7);
  const jwk = publicJwkFromSeed(seed);
  const files = new Map<string, Uint8Array>();
  files.set('README.md', enc(options.readme));
  files.set('sci.json', enc(JSON.stringify(options.sci)));
  if (options.license !== undefined) files.set('LICENSE', enc(options.license));
  for (const [path, bytes] of Object.entries(options.files ?? {})) files.set(path, bytes);
  const sorted = [...files.keys()].sort();
  const listing: Record<string, { sha256: string; bytes: number }> = {};
  for (const path of sorted) {
    const bytes = files.get(path) as Uint8Array;
    listing[path] = { sha256: sha256Hex(bytes), bytes: bytes.length };
  }
  const manifest = enc(
    JSON.stringify({ schema: 'sci-publication/0.1', public_key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, files: listing }),
  );
  const signature = signEd25519(seed, manifest);
  const ordered = new Map(sorted.map((p) => [p, files.get(p) as Uint8Array]));
  return { id: sha256Hex(manifest), manifest, signature, files: ordered, zip: buildCanonicalZip(manifest, signature, ordered), x: jwk.x };
}

export const DESCRIPTOR = 'https://archive.test/sci/archive.json';
export const SITE = 'https://sciscape.test';

export interface MockNet {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  calls: { url: string; init?: RequestInit }[];
}

/**
 * Network double: an archive serving `bundle` through entry_url (with optional overrides) and
 * Sciscape's own endpoints on SITE.
 */
export function mockNet(bundle: TestBundle, overrides: Record<string, () => Response> = {}): MockNet {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = async (input: string, init?: RequestInit): Promise<Response> => {
    calls.push(init ? { url: input, init } : { url: input });
    const override = overrides[input];
    if (override) return override();
    const url = new URL(input);
    if (input === DESCRIPTOR) {
      return Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://archive.test/p/{id}/{+path}' });
    }
    const entry = /^\/p\/([0-9a-f]{64})\/(.+)$/.exec(url.pathname);
    if (url.origin === 'https://archive.test' && entry) {
      if (entry[1] !== bundle.id) return new Response('missing', { status: 404 });
      const path = decodeURIComponent(entry[2] ?? '');
      const bytes = path === 'manifest.json' ? bundle.manifest : path === 'manifest.json.sig' ? bundle.signature : bundle.files.get(path);
      return bytes ? new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200 }) : new Response('missing', { status: 404 });
    }
    if (url.origin === SITE) {
      if (url.pathname === '/.well-known/sci/index.json') {
        return Response.json({
          schema: 'sci-index/0.1',
          publication_lookup_url: `${SITE}/api/publications/{id}/sources`,
          revocation_lookup_url: `${SITE}/api/keys/{x}/revocation/{file}`,
          timestamp_lookup_url: `${SITE}/api/publications/{id}/timestamps`,
        });
      }
      if (url.pathname.endsWith('/sources')) return Response.json({ descriptors: [DESCRIPTOR] });
      if (url.pathname === '/api/catalog/publications') {
        return Response.json([
          {
            accepted_at: '2026-11-07T12:00:00Z',
            admission_accounts: [{ type: 'domain', id: 'lab.example' }],
            current_accounts: [],
            association_checked_at: null,
            revoked: false,
          },
        ]);
      }
      if (url.pathname === '/api/submit/report') return Response.json({ report_id: 'r1' }, { status: 202 });
      return Response.json({ error: { code: 'not_found', message: 'nf', retryable: false } }, { status: 404 });
    }
    throw new TypeError('Failed to fetch');
  };
  return { fetch: fetchFn, calls };
}
