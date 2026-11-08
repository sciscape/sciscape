/**
 * Request handling shared by every Edge Function: gateway and cron
 * authentication, trusted client IP, CORS, the API error envelope (DESIGN.md
 * "Shared API behavior"), bounded body reads, and strict JSON parsing under
 * SCI protocol section 7.
 */
import { isObject, type JsonObject, type JsonValue, parseJsonBytes, toIssue } from "./sci.ts";

export const GATEWAY_SECRET_HEADER = "x-sciscape-gateway-secret";
export const CLIENT_IP_HEADER = "x-sciscape-client-ip";
export const CRON_SECRET_HEADER = "x-sciscape-cron-secret";

/** An error that maps directly to an API error response. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly extra: { reason?: string; retryAfterSeconds?: number } = {},
  ) {
    super(message);
  }
}

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "retry-after",
  "access-control-max-age": "86400",
};

function baseHeaders(extra: Record<string, string> = {}): Headers {
  const h = new Headers(CORS_HEADERS);
  h.set("cache-control", "no-store");
  h.set("x-content-type-options", "nosniff");
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return h;
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const h = baseHeaders(headers);
  h.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status, headers: h });
}

/** `{"error":{"code","message","retryable"[,"reason"]}}` with `Retry-After` when given. */
export function errorResponse(e: ApiError): Response {
  const error: Record<string, unknown> = { code: e.code, message: e.message, retryable: e.retryable };
  if (e.extra.reason) error.reason = e.extra.reason;
  const headers: Record<string, string> = {};
  if (e.extra.retryAfterSeconds !== undefined) headers["retry-after"] = String(Math.max(1, e.extra.retryAfterSeconds));
  return jsonResponse(e.status, { error }, headers);
}

export function preflightResponse(): Response {
  return new Response(null, { status: 204, headers: baseHeaders() });
}

/** Constant-time comparison of two strings (compares SHA-256 digests, so lengths do not leak). */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Require the shared secret header. A missing configured secret fails closed. */
export async function requireSecret(req: Request, header: string, expected: string | undefined): Promise<void> {
  if (!expected) throw new ApiError(503, "service_unavailable", "Service is not configured", true);
  const supplied = req.headers.get(header);
  if (supplied === null || !(await constantTimeEqual(supplied, expected))) {
    throw new ApiError(401, "unauthorized", "Missing or invalid gateway credentials");
  }
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** True for an IPv4 dotted quad or an IPv6 literal (no zone, no brackets). */
export function isIpLiteral(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (!value.includes(":") || value.length > 45 || !/^[0-9A-Fa-f:.]+$/.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 2;
  } catch {
    return false;
  }
}

/**
 * Client IP from the trusted gateway header only. Caller-supplied forwarding
 * headers (`X-Forwarded-For`, `Forwarded`, `CF-Connecting-IP`) are ignored.
 */
export function clientIp(req: Request): string {
  const ip = req.headers.get(CLIENT_IP_HEADER)?.trim() ?? "";
  if (!isIpLiteral(ip)) throw new ApiError(400, "malformed_request", "Missing or invalid client address");
  return ip;
}

/** Read the request body with a hard byte limit (413 when exceeded). */
export async function readBody(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    throw new ApiError(413, "request_too_large", `Request body exceeds ${maxBytes} bytes`);
  }
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ApiError(413, "request_too_large", `Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function mediaType(req: Request): string {
  return (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

export function requireJsonContentType(req: Request): void {
  if (mediaType(req) !== "application/json") {
    throw new ApiError(400, "malformed_request", "Content-Type must be application/json");
  }
}

/**
 * Parse a JSON object under SCI protocol section 7 (duplicate keys, unpaired
 * surrogates, BOM) and reject fields outside `allowed`.
 */
export function parseStrictObject(bytes: Uint8Array, allowed: readonly string[]): JsonObject {
  let value: JsonValue;
  try {
    value = parseJsonBytes(bytes, { maxDepth: 8 });
  } catch (error) {
    throw new ApiError(400, "malformed_request", `Malformed JSON: ${toIssue(error).message}`);
  }
  if (!isObject(value)) throw new ApiError(400, "malformed_request", "Request body must be a JSON object");
  for (const key of value.keys()) {
    if (!allowed.includes(key)) throw new ApiError(400, "malformed_request", `Unknown field: ${key.slice(0, 64)}`);
  }
  return value;
}

/** Wraps a handler with method/preflight handling and uniform error mapping. */
export function serveJson(
  handler: (req: Request) => Promise<Response>,
  log: Logger = defaultLogger,
): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === "OPTIONS") return preflightResponse();
    if (req.method !== "POST") {
      const r = errorResponse(new ApiError(405, "method_not_allowed", "Use POST"));
      r.headers.set("allow", "POST, OPTIONS");
      return r;
    }
    try {
      return await handler(req);
    } catch (error) {
      return errorResponse(toApiError(error, log));
    }
  };
}

export interface Logger {
  error(event: string, detail?: Record<string, unknown>): void;
  info(event: string, detail?: Record<string, unknown>): void;
}

/** Structured logs. Callers never pass publication contents, secrets, or SQL text. */
export const defaultLogger: Logger = {
  error: (event, detail = {}) => console.error(JSON.stringify({ level: "error", event, ...detail })),
  info: (event, detail = {}) => console.log(JSON.stringify({ level: "info", event, ...detail })),
};

/** Map any thrown value to an ApiError; unknown errors become 500 without detail. */
export function toApiError(error: unknown, log: Logger = defaultLogger): ApiError {
  if (error instanceof ApiError) return error;
  log.error("unhandled_error", { name: error instanceof Error ? error.name : typeof error });
  return new ApiError(500, "internal_error", "Internal error", false);
}
