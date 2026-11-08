/**
 * Minimal DER encoder for RFC 3161 TimeStampReq (the SCI library verifies
 * responses but does not build requests).
 *
 *   TimeStampReq ::= SEQUENCE {
 *     version        INTEGER { v1(1) },
 *     messageImprint MessageImprint,   -- SHA-256 of the signature bytes
 *     nonce          INTEGER OPTIONAL,
 *     certReq        BOOLEAN DEFAULT FALSE }
 */

function encodeLength(n: number): number[] {
  if (n < 0x80) return [n];
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

export function tlv(tag: number, content: Uint8Array | number[]): Uint8Array {
  const c = content instanceof Uint8Array ? Array.from(content) : content;
  return new Uint8Array([tag, ...encodeLength(c.length), ...c]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** DER INTEGER content for a nonnegative big-endian magnitude (minimal, sign-safe). */
export function integerContent(magnitude: Uint8Array): Uint8Array {
  let i = 0;
  while (i < magnitude.length - 1 && magnitude[i] === 0) i++;
  const m = magnitude.slice(i);
  if (m.length === 0) return new Uint8Array([0]);
  return m[0] & 0x80 ? concat(new Uint8Array([0]), m) : m;
}

/** AlgorithmIdentifier for id-sha256 (2.16.840.1.101.3.4.2.1) with NULL parameters. */
const SHA256_ALGORITHM = tlv(0x30, [0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00]);

export interface TimeStampRequestOptions {
  /** Optional nonce as a big-endian magnitude. */
  readonly nonce?: Uint8Array;
  /** Ask the TSA to include its signing certificate (default true). */
  readonly certReq?: boolean;
}

/** DER TimeStampReq over a 32-byte SHA-256 digest. */
export function encodeTimeStampReq(sha256Digest: Uint8Array, options: TimeStampRequestOptions = {}): Uint8Array {
  if (sha256Digest.length !== 32) throw new RangeError("SHA-256 digest must be 32 bytes");
  const parts = [
    tlv(0x02, [0x01]),
    tlv(0x30, concat(SHA256_ALGORITHM, tlv(0x04, sha256Digest))),
  ];
  if (options.nonce) parts.push(tlv(0x02, integerContent(options.nonce)));
  if (options.certReq ?? true) parts.push(tlv(0x01, [0xff]));
  return tlv(0x30, concat(...parts));
}
