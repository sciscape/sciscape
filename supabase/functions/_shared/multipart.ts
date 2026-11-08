/**
 * Strict multipart/form-data parser for submission endpoints. Part bodies are
 * returned as exact bytes (no charset decoding or newline normalization), so
 * signed files keep their original bytes. Duplicate, unknown, oversized, and
 * missing required parts are rejected.
 */
import { ApiError } from "./http.ts";

export interface PartRule {
  readonly required: boolean;
  readonly maxBytes: number;
}

export type PartRules = Readonly<Record<string, PartRule>>;

const CRLF = new Uint8Array([13, 10]);
const MAX_HEADER_BYTES = 2048;

function indexOf(hay: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  const last = hay.length - needle.length;
  outer: for (let i = from; i <= last; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function malformed(message: string): never {
  throw new ApiError(400, "malformed_request", message);
}

/** Extract the boundary parameter from a multipart/form-data Content-Type. */
export function multipartBoundary(contentType: string | null): string {
  if (!contentType) malformed("Content-Type must be multipart/form-data");
  const [type, ...params] = contentType.split(";");
  if (type.trim().toLowerCase() !== "multipart/form-data") malformed("Content-Type must be multipart/form-data");
  for (const p of params) {
    const eq = p.indexOf("=");
    if (eq < 0) continue;
    if (p.slice(0, eq).trim().toLowerCase() !== "boundary") continue;
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    if (!/^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$/.test(v) || v.endsWith(" ")) malformed("Invalid multipart boundary");
    return v;
  }
  malformed("Missing multipart boundary");
}

function partName(headerText: string): string {
  let name: string | undefined;
  for (const line of headerText.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) malformed("Malformed part header");
    const field = line.slice(0, colon).trim().toLowerCase();
    if (field !== "content-disposition") continue;
    if (name !== undefined) malformed("Duplicate Content-Disposition header");
    const value = line.slice(colon + 1);
    const [disp, ...params] = value.split(";");
    if (disp.trim().toLowerCase() !== "form-data") malformed("Part disposition must be form-data");
    for (const p of params) {
      const m = /^\s*name\s*=\s*(?:"([^"\\]*)"|([^\s;"]+))\s*$/i.exec(p);
      if (m) {
        if (name !== undefined) malformed("Duplicate part name parameter");
        name = m[1] ?? m[2];
      }
    }
  }
  if (name === undefined || name === "") malformed("Part without a name");
  return name;
}

/** Parse a multipart body into named parts according to `rules`. */
export function parseMultipart(
  body: Uint8Array,
  contentType: string | null,
  rules: PartRules,
): Map<string, Uint8Array> {
  const boundary = multipartBoundary(contentType);
  const enc = new TextEncoder();
  const delimiter = enc.encode(`--${boundary}`);
  const between = enc.encode(`\r\n--${boundary}`);
  const parts = new Map<string, Uint8Array>();

  // Preamble is permitted before the first delimiter.
  let pos = indexOf(body, delimiter, 0);
  if (pos < 0) malformed("Multipart body has no boundary");
  // A preamble must end with CRLF before the first delimiter.
  if (pos > 0 && !(pos >= 2 && body[pos - 2] === CRLF[0] && body[pos - 1] === CRLF[1])) {
    malformed("Malformed multipart preamble");
  }
  pos += delimiter.length;
  for (let count = 0;; count++) {
    if (count > Object.keys(rules).length) malformed("Too many multipart parts");
    // After a delimiter: "--" closes, otherwise optional whitespace then CRLF.
    if (body[pos] === 45 && body[pos + 1] === 45) break;
    while (body[pos] === 32 || body[pos] === 9) pos++;
    if (body[pos] !== 13 || body[pos + 1] !== 10) malformed("Malformed multipart delimiter");
    pos += 2;
    const headerEnd = indexOf(body, enc.encode("\r\n\r\n"), pos);
    if (headerEnd < 0 || headerEnd - pos > MAX_HEADER_BYTES) malformed("Malformed part headers");
    const headerText = new TextDecoder("utf-8", { fatal: false }).decode(body.subarray(pos, headerEnd));
    const name = partName(headerText);
    const rule = rules[name];
    if (!rule) malformed(`Unknown part: ${name.slice(0, 64)}`);
    if (parts.has(name)) malformed(`Duplicate part: ${name.slice(0, 64)}`);
    const dataStart = headerEnd + 4;
    const next = indexOf(body, between, dataStart);
    if (next < 0) malformed("Unterminated multipart part");
    if (next - dataStart > rule.maxBytes) {
      throw new ApiError(413, "request_too_large", `Part ${name} exceeds ${rule.maxBytes} bytes`);
    }
    parts.set(name, body.slice(dataStart, next));
    pos = next + between.length;
  }
  for (const [name, rule] of Object.entries(rules)) {
    if (rule.required && !parts.has(name)) malformed(`Missing part: ${name}`);
  }
  return parts;
}
