/**
 * Local HTTP server standing in for external hosts. Requests to
 * `https://<host>/<path>` are rewritten by `fetchImpl` to
 * `http://127.0.0.1:<port>/<host>/<path>`, so the production fetch guard runs
 * unchanged (with a stub resolver that maps every test host to a public IP).
 */
import { createGuardedFetch, type FetchLike } from "../../../functions/_shared/fetch_guard.ts";

export type Route =
  | Uint8Array
  | string
  | { status: number; body?: Uint8Array | string; headers?: Record<string, string> }
  | ((req: Request) => Response | Promise<Response>);

export class TestHosts {
  readonly routes = new Map<string, Route>();
  readonly hits = new Map<string, number>();
  readonly requests: { url: string; method: string; body: Uint8Array }[] = [];
  #server: Deno.HttpServer<Deno.NetAddr>;
  readonly port: number;

  constructor() {
    this.#server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => this.#handle(req));
    this.port = this.#server.addr.port;
  }

  /** `set("https://archive.test/a.json", bytes)` */
  set(url: string, route: Route): void {
    const u = new URL(url);
    this.routes.set(`${u.host}${u.pathname}`, route);
  }

  delete(url: string): void {
    const u = new URL(url);
    this.routes.delete(`${u.host}${u.pathname}`);
  }

  hitCount(url: string): number {
    const u = new URL(url);
    return this.hits.get(`${u.host}${u.pathname}`) ?? 0;
  }

  async #handle(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const key = decodeURIComponent(u.pathname.slice(1));
    this.hits.set(key, (this.hits.get(key) ?? 0) + 1);
    const body = new Uint8Array(await req.clone().arrayBuffer());
    const slash = key.indexOf("/");
    this.requests.push({ url: `https://${key.slice(0, slash)}${key.slice(slash)}`, method: req.method, body });
    const route = this.routes.get(key);
    if (route === undefined) return new Response("not found", { status: 404 });
    if (typeof route === "function") return await route(req);
    if (route instanceof Uint8Array || typeof route === "string") {
      const bytes = typeof route === "string" ? new TextEncoder().encode(route) : route;
      return serveBytes(req, bytes);
    }
    return new Response((route.body ?? null) as BodyInit | null, { status: route.status, headers: route.headers });
  }

  /** Rewrites external URLs to this server (passes through `redirect: manual`). */
  readonly fetchImpl: FetchLike = (input, init) => {
    const u = new URL(input);
    return fetch(`http://127.0.0.1:${this.port}/${u.host}${u.pathname}${u.search}`, init);
  };

  /** The production guard over this server; every host resolves to a public address. */
  guardedFetch(): FetchLike {
    return createGuardedFetch({
      fetchImpl: this.fetchImpl,
      resolve: () => Promise.resolve(["93.184.216.34"]),
      timeoutMs: 10_000,
    });
  }

  async close(): Promise<void> {
    await this.#server.shutdown();
  }
}

/** Serve bytes with single-range support (206 + Content-Range). */
export function serveBytes(req: Request, bytes: Uint8Array): Response {
  const range = req.headers.get("range");
  const total = bytes.length;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start: number;
      let end: number;
      if (m[1] === "") {
        start = Math.max(0, total - Number(m[2]));
        end = total - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
      }
      if (start <= end && start < total) {
        return new Response(bytes.slice(start, end + 1), {
          status: 206,
          headers: { "content-range": `bytes ${start}-${end}/${total}`, "accept-ranges": "bytes" },
        });
      }
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${total}` } });
    }
  }
  return new Response(bytes.slice(), { status: 200, headers: { "accept-ranges": "bytes" } });
}
