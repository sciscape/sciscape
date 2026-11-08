/** Corpus fixtures, test keys, and bundle/claim builders. */
import {
  base64UrlEncode,
  buildCanonicalZip,
  publicJwkFromSeed,
  sha256,
  sha256Hex,
  signEd25519,
  verifyZipBundle,
} from "../../../functions/_shared/sci.ts";

const FIXTURES = new URL("../fixtures/", import.meta.url);
const enc = new TextEncoder();

export function fixture(path: string): Uint8Array<ArrayBuffer> {
  return Deno.readFileSync(new URL(path, FIXTURES)) as Uint8Array<ArrayBuffer>;
}

export function fixtureText(path: string): string {
  return Deno.readTextFileSync(new URL(path, FIXTURES));
}

/** The corpus publisher seed (public, test only). */
export const CORPUS_SEED = sha256(enc.encode("SCI conformance fixtures: PUBLIC TEST KEY, NOT FOR PRODUCTION"));
export const CORPUS_X = publicJwkFromSeed(CORPUS_SEED).x;

export function seedFrom(label: string): Uint8Array {
  return sha256(enc.encode(`sciscape function tests: ${label}`));
}

export interface TestBundle {
  readonly id: string;
  readonly zip: Uint8Array;
  readonly manifest: Uint8Array;
  readonly signature: Uint8Array;
  readonly files: Map<string, Uint8Array>;
  readonly x: string;
}

export function corpusMinimal(): TestBundle {
  const zip = fixture("minimal-baseline.zip");
  return { ...readZipSync(zip), zip, x: CORPUS_X };
}

let license: Uint8Array | undefined;

/** The approved baseline LICENSE bytes, taken from the corpus bundle. */
export async function baselineLicense(): Promise<Uint8Array> {
  if (!license) {
    const b = await verifyZipBundle(fixture("minimal-baseline.zip"), { retain: () => true });
    license = b.files.get("LICENSE")!;
  }
  return license;
}

function readZipSync(
  zip: Uint8Array,
): { id: string; manifest: Uint8Array; signature: Uint8Array; files: Map<string, Uint8Array> } {
  // Canonical ZIPs store entries uncompressed with manifest.json first, then the signature.
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries: [string, Uint8Array][] = [];
  let o = 0;
  while (view.getUint32(o, true) === 0x04034b50) {
    const size = view.getUint32(o + 18, true);
    const nameLen = view.getUint16(o + 26, true);
    const extraLen = view.getUint16(o + 28, true);
    const name = new TextDecoder().decode(zip.subarray(o + 30, o + 30 + nameLen));
    const start = o + 30 + nameLen + extraLen;
    entries.push([name, zip.slice(start, start + size)]);
    o = start + size;
  }
  const map = new Map(entries);
  const manifest = map.get("manifest.json")!;
  const signature = map.get("manifest.json.sig")!;
  map.delete("manifest.json");
  map.delete("manifest.json.sig");
  return { id: sha256Hex(manifest), manifest, signature, files: map };
}

export interface BuildOptions {
  readonly seed?: Uint8Array;
  readonly title?: string;
  readonly citations?: unknown[];
  readonly withLicense?: boolean;
  readonly manifestExtra?: Record<string, unknown>;
  /** Files added under their exact paths and listed as display items. */
  readonly display?: Readonly<Record<string, Uint8Array>>;
  readonly schema?: string;
}

/** Build and sign a canonical bundle (baseline unless `withLicense: false`). */
export async function buildBundle(opts: BuildOptions = {}): Promise<TestBundle> {
  const seed = opts.seed ?? CORPUS_SEED;
  const jwk = publicJwkFromSeed(seed);
  const meta: Record<string, unknown> = {
    title: opts.title ?? "Sciscape function test publication",
    abstract: "Synthetic bundle built by the Edge Function tests.",
  };
  if (opts.citations) meta.citations = opts.citations;
  if (opts.display) meta.display = Object.keys(opts.display).map((path) => ({ path }));
  const files = new Map<string, Uint8Array>();
  if (opts.withLicense ?? true) files.set("LICENSE", await baselineLicense());
  files.set("README.md", enc.encode(`# ${meta.title}\n`));
  for (const [path, bytes] of Object.entries(opts.display ?? {})) files.set(path, bytes);
  files.set("sci.json", enc.encode(JSON.stringify(meta)));
  const listed: Record<string, { sha256: string; bytes: number }> = {};
  for (const [path, bytes] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    listed[path] = { sha256: sha256Hex(bytes), bytes: bytes.length };
  }
  const manifest = enc.encode(JSON.stringify({
    schema: opts.schema ?? "sci-publication/0.1",
    public_key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
    files: listed,
    ...(opts.manifestExtra ?? {}),
  }));
  const signature = signEd25519(seed, manifest);
  const zip = buildCanonicalZip(manifest, signature, files);
  return { id: sha256Hex(manifest), zip, manifest, signature, files, x: jwk.x };
}

/** A signed key claim (§5.2.1) and its signature. */
export function signClaim(
  seed: Uint8Array,
  account: { type: string; id: string },
  expires: Date,
): { claim: Uint8Array; signature: Uint8Array; x: string } {
  const jwk = publicJwkFromSeed(seed);
  const claim = enc.encode(JSON.stringify({
    schema: "sci-key-claim/0.1",
    public_key: { kty: "OKP", crv: "Ed25519", x: jwk.x },
    account,
    expires: expires.toISOString().replace(/\.\d{3}Z$/, "Z"),
  }));
  return { claim, signature: signEd25519(seed, claim), x: jwk.x };
}

export function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86400_000);
}

export { base64UrlEncode };
