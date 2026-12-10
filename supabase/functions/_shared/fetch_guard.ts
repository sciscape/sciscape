/**
 * Outbound fetch guard (DESIGN.md "Shared API behavior"): HTTPS only, no
 * credentials in URLs, every destination host resolved and every resolved
 * address checked (private, loopback, link-local, metadata, and other
 * non-public ranges are refused), redirects followed manually with the same
 * checks and a hop bound, per-request timeout, response size limit, and only
 * an allow-listed set of request headers (no service credentials).
 *
 * Residual risk: Deno's fetch resolves the host again after our check, so a
 * DNS server that answers differently within milliseconds could still win a
 * race. Checking every A/AAAA answer before each hop narrows this to that
 * window; there is no API to pin the connection address with TLS SNI.
 */
import { isIpAddressLiteral, isPublicAddress } from "./ip.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type Resolver = (host: string) => Promise<string[]>;

// The guard follows each hop itself, and limitBody reconstructs the response.
const followedRedirects = new WeakSet<Response>();

export function followedRedirect(response: Response): boolean {
  return response.redirected || followedRedirects.has(response);
}

export type GuardErrorKind = "scheme" | "credentials" | "blocked_destination" | "dns" | "redirect" | "too_large";

/** Thrown for refused requests. Extends TypeError like a network failure. */
export class FetchGuardError extends TypeError {
  constructor(readonly kind: GuardErrorKind, message: string) {
    super(message);
    this.name = "FetchGuardError";
  }
}

export interface FetchGuardOptions {
  /** Underlying fetch (default `globalThis.fetch`). Tests inject a router. */
  readonly fetchImpl?: FetchLike;
  /** DNS resolver returning all A and AAAA answers (default `Deno.resolveDns`). */
  readonly resolve?: Resolver;
  /** Permit plain HTTP (tests only). */
  readonly allowHttp?: boolean;
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly userAgent?: string;
}

const BLOCKED_NAME_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];
const FORWARDED_HEADERS = new Set(["range", "accept", "content-type", "if-none-match", "if-modified-since"]);

export async function defaultResolve(host: string): Promise<string[]> {
  // Fail closed if the runtime offers no resolver: nothing is fetched unchecked.
  if (typeof Deno.resolveDns !== "function") throw new FetchGuardError("dns", "DNS resolution is unavailable");
  const results = await Promise.allSettled([Deno.resolveDns(host, "A"), Deno.resolveDns(host, "AAAA")]);
  const out: string[] = [];
  for (const r of results) if (r.status === "fulfilled") out.push(...r.value);
  if (out.length === 0) throw new FetchGuardError("dns", `Could not resolve ${host}`);
  return out;
}

/** Validate a URL and its resolved addresses. Throws FetchGuardError when refused. */
export async function checkDestination(url: URL, opts: FetchGuardOptions): Promise<void> {
  if (url.protocol !== "https:" && !(opts.allowHttp && url.protocol === "http:")) {
    throw new FetchGuardError("scheme", "Only HTTPS destinations are permitted");
  }
  if (url.username || url.password) throw new FetchGuardError("credentials", "URLs with credentials are refused");
  let host = url.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "" || host === "localhost" || BLOCKED_NAME_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new FetchGuardError("blocked_destination", "Destination is not permitted");
  }
  const addresses = isIpAddressLiteral(host) ? [host] : await (opts.resolve ?? defaultResolve)(host);
  if (addresses.length === 0) throw new FetchGuardError("dns", `Could not resolve ${host}`);
  for (const a of addresses) {
    if (!isPublicAddress(a)) throw new FetchGuardError("blocked_destination", "Destination is not permitted");
  }
}

function limitBody(res: Response, maxBytes: number): Response {
  if (!res.body) return res;
  let total = 0;
  const limited = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.length;
        if (total > maxBytes) controller.error(new FetchGuardError("too_large", "Response exceeds size limit"));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Create a guarded fetch with the policy above. */
export function createGuardedFetch(opts: FetchGuardOptions = {}): FetchLike {
  const inner = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const maxRedirects = opts.maxRedirects ?? 5;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxBytes = opts.maxResponseBytes ?? 80 * 1024 * 1024;
  const userAgent = opts.userAgent ?? "Sciscape-Verifier/0.1 (+https://sciscape.io/api/docs)";

  return async (input, init = {}) => {
    const mode: RequestRedirect = init.redirect ?? "follow";
    let url = new URL(input);
    let method = (init.method ?? "GET").toUpperCase();
    let body = init.body ?? null;
    const headers = new Headers();
    new Headers(init.headers).forEach((value, key) => {
      if (FORWARDED_HEADERS.has(key.toLowerCase())) headers.set(key, value);
    });
    headers.set("user-agent", userAgent);

    for (let hop = 0;; hop++) {
      await checkDestination(url, opts);
      const signals = [AbortSignal.timeout(timeoutMs)];
      if (init.signal) signals.push(init.signal);
      const res = await inner(url.toString(), {
        method,
        headers,
        body,
        redirect: "manual",
        credentials: "omit",
        signal: AbortSignal.any(signals),
      });
      const location = res.headers.get("location");
      if (res.status < 300 || res.status > 399 || res.status === 304 || location === null) {
        const result = limitBody(res, maxBytes);
        if (hop > 0 || res.redirected) followedRedirects.add(result);
        return result;
      }
      if (mode === "manual") return res;
      await res.body?.cancel().catch(() => undefined);
      if (mode === "error") throw new FetchGuardError("redirect", "Redirects are not permitted for this request");
      if (hop >= maxRedirects) throw new FetchGuardError("redirect", "Too many redirects");
      url = new URL(location, url);
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = null;
        headers.delete("content-type");
      }
    }
  };
}
