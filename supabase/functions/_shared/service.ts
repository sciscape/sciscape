import { Incomplete, Invalid, Unsupported } from "@sci/protocol";
import { handle as revocationLookup } from "../key-revocation-lookup/index.ts";
import { handle as lookup } from "../publication-lookup/index.ts";
import { handle as prefix } from "../publication-prefix/index.ts";
import { handle as key_revocation } from "../submit-key-revocation/index.ts";
import { handle as publication } from "../submit-publication/index.ts";
import { handle as report } from "../submit-report/index.ts";
import { handle as timestamp } from "../submit-timestamp/index.ts";
import { error } from "./http.ts";
import type { Repository } from "./store.ts";
import type { Transport } from "./transport.ts";
const writes: Record<string, typeof publication> = {
  "/api/submit/publication": publication,
  "/api/submit/key_revocation": key_revocation,
  "/api/submit/timestamp": timestamp,
  "/api/submit/report": report,
};
export function handler(
  store: Repository,
  transport: Transport,
): (request: Request, ip?: string) => Promise<Response> {
  return async (request, ip = "local-test") => {
    const url = new URL(request.url),
      path = url.pathname;
    try {
      if (request.method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET,HEAD,POST,OPTIONS",
            "access-control-allow-headers": "Content-Type",
            "access-control-expose-headers": "Retry-After,Content-Range",
          },
        });
      let match: RegExpExecArray | null;
      if (
        request.method === "GET" &&
        (match =
          /^\/api\/publications\/([0-9a-f]{64})\/(sources|state|timestamps|access)$/.exec(
            path,
          ))
      )
        return await lookup(store, match[1], match[2]);
      if (
        request.method === "GET" &&
        (match = /^\/api\/prefix\/([0-9a-f]{12,63})$/.exec(path))
      )
        return await prefix(store, match[1]);
      if (
        request.method === "GET" &&
        (match =
          /^\/api\/keys\/([A-Za-z0-9_-]{43})\/revocation\/(revocation\.json(?:\.sig(?:\.tsr)?)?)$/.exec(
            path,
          ))
      )
        return await revocationLookup(store, match[1], match[2]);
      if (request.method !== "POST") return error("not_found", 404);
      if (!(await store.allowWrite(ip))) {
        const r = error("rate_limited", 429);
        r.headers.set("retry-after", "1");
        return r;
      }
      if (Number(request.headers.get("content-length") ?? 0) > 1048576)
        return error("request_limit", 413);
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = request.body?.getReader();
      if (reader)
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.length;
          if (size > 1048576) {
            await reader.cancel();
            return error("request_limit", 413);
          }
          chunks.push(part.value);
        }
      const raw = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        raw.set(chunk, offset);
        offset += chunk.length;
      }
      const operation = writes[path];
      return operation
        ? await operation(request, raw, store, transport, ip)
        : error("unsupported_capability", 404);
    } catch (e) {
      if (e instanceof Unsupported) return error("unsupported_schema", 422);
      if (e instanceof Invalid)
        return error("validation_failed", 422, e.message);
      if (e instanceof Incomplete) return error("source_unavailable", 503);
      if (e instanceof Error && e.message === "blocked")
        return error("policy_refused", 403);
      return error("service_unavailable", 503);
    }
  };
}
