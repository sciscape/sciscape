/** Response helpers: CORS, security headers, the API error format, HTML responses. */

/** Headers browsers may read from API responses (pagination and retry handling). */
export const CORS_EXPOSE_HEADERS =
  'Content-Range, Range-Unit, Preference-Applied, Retry-After, Location, Content-Location, Content-Length, X-Robots-Tag';
/** Request headers browsers may send to public APIs. */
export const CORS_ALLOW_HEADERS = 'Accept, Accept-Profile, Content-Type, Prefer, Range, Range-Unit';

/** CSP for HTML pages: own scripts and styles only; verified images arrive as blob: URLs. */
export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "connect-src 'self' https:",
  "font-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

/** CSP for non-HTML API responses. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; sandbox";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

export function setSecurityHeaders(headers: Headers, csp: string): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', csp);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
}

export function setCors(headers: Headers): void {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
}

/** Headers for every public API response (including errors). */
export function apiHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init);
  setCors(headers);
  setSecurityHeaders(headers, API_CSP);
  return headers;
}

export interface ErrorOptions {
  retryAfter?: number;
  allow?: string;
  headers?: HeadersInit;
}

/** Sciscape API error: `{"error":{"code","message","retryable"}}`. */
export function jsonError(status: number, code: string, message: string, retryable = false, options: ErrorOptions = {}): Response {
  const headers = apiHeaders(options.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  if (options.retryAfter !== undefined) headers.set('Retry-After', String(options.retryAfter));
  if (options.allow) headers.set('Allow', options.allow);
  return new Response(JSON.stringify({ error: { code, message, retryable } }), { status, headers });
}

export function serviceUnavailable(message = 'Service temporarily unavailable'): Response {
  return jsonError(503, 'service_unavailable', message, true, { retryAfter: 30 });
}

export function methodNotAllowed(allowed: readonly string[]): Response {
  return jsonError(405, 'method_not_allowed', 'Method not allowed', false, { allow: allowed.join(', ') });
}

export function jsonResponse(body: unknown, status = 200, cacheControl = 'no-store', extra?: HeadersInit): Response {
  const headers = apiHeaders(extra);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', cacheControl);
  return new Response(JSON.stringify(body), { status, headers });
}

/** Answer an OPTIONS request: CORS preflight or a plain `Allow` response. */
export function optionsResponse(request: Request, allowed: readonly string[]): Response {
  const headers = apiHeaders();
  const methods = [...allowed, 'OPTIONS'].join(', ');
  headers.set('Allow', methods);
  if (request.headers.has('Access-Control-Request-Method')) {
    headers.set('Access-Control-Allow-Methods', methods);
    headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
    headers.set('Access-Control-Max-Age', '86400');
  }
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 204, headers });
}

export interface HtmlOptions {
  status?: number;
  noindex?: boolean;
  cacheControl?: string;
  headers?: HeadersInit;
}

export function htmlResponse(body: string, options: HtmlOptions = {}): Response {
  const headers = new Headers(options.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  setSecurityHeaders(headers, PAGE_CSP);
  headers.set('Cache-Control', options.cacheControl ?? 'no-cache');
  if (options.noindex) headers.set('X-Robots-Tag', 'noindex');
  return new Response(body, { status: options.status ?? 200, headers });
}

export function redirect(location: string, status: 301 | 302 | 303 | 307 | 308, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Location', location);
  setSecurityHeaders(h, API_CSP);
  if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
  return new Response(null, { status, headers: h });
}

export function textResponse(body: string, contentType: string, cacheControl: string, status = 200): Response {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', cacheControl);
  setSecurityHeaders(headers, API_CSP);
  return new Response(body, { status, headers });
}

/** Drop the body of a response to a HEAD request, keeping status and headers. */
export function forHead(request: Request, response: Response): Response {
  if (request.method !== 'HEAD' || response.body === null) return response;
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
}
