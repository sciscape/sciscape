import {
  Invalid,
  Unsupported,
  Incomplete,
  parseJSON,
  keys,
  manifest,
  verify,
  unzip,
  record,
  hash,
  citationKey,
  type Publication,
  type ObjectValue,
} from "@sci/protocol";
import { getDomain } from "tldts";
import { externalURL, type Transport } from "./transport.js";
import type { Repository, Claim } from "./store.js";
const ID = /^[0-9a-f]{64}$/;
export function validID(id: unknown): id is string {
  return typeof id === "string" && id.length === 64 && ID.test(id);
}
export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}
function error(code: string, status: number, message = code): Response {
  return json(
    { error: { code, message, retryable: status === 429 || status === 503 } },
    status,
  );
}
export function expand(template: string, id: string, path = ""): string {
  if (
    typeof template !== "string" ||
    /\{(?!id\}|id2\}|\+path\})/.test(template)
  )
    throw new Invalid("archive template");
  return template
    .replaceAll("{id}", id)
    .replaceAll("{id2}", id.slice(0, 2))
    .replaceAll("{+path}", path.split("/").map(encodeURIComponent).join("/"));
}
export async function retrieve(
  transport: Transport,
  descriptor: string,
  id: string,
): Promise<Publication> {
  externalURL(descriptor);
  const d = parseJSON(await transport.get(descriptor, 65536));
  if (d?.schema !== "sci-archive/0.1") throw new Unsupported("archive schema");
  if (typeof d.bundle_url === "string")
    return verify(unzip(await transport.get(expand(d.bundle_url, id))), id);
  if (typeof d.entry_url !== "string")
    throw new Invalid("archive has no manifest route");
  const mb = await transport.get(
      expand(d.entry_url, id, "manifest.json"),
      262144,
    ),
    sig = await transport.get(expand(d.entry_url, id, "manifest.json.sig"), 64);
  const m = manifest(mb, sig, id);
  let total = mb.length + sig.length;
  const entries: Record<string, Uint8Array> = {
    "manifest.json": mb,
    "manifest.json.sig": sig,
  };
  for (const [path, e] of Object.entries(m.files)) {
    total += e.bytes;
    if (total > 67108864)
      throw new Incomplete("source exceeds baseline budget");
    entries[path] = await transport.get(
      expand(d.entry_url, id, path),
      Math.max(e.bytes, 1),
    );
  }
  return verify(entries, id);
}
async function claim(
  transport: Transport,
  hint: ObjectValue,
  p: Publication,
): Promise<Claim | null> {
  try {
    keys(hint, ["type", "id"]);
    if (hint.type !== "domain" || typeof hint.id !== "string") return null;
    if (getDomain(hint.id, { allowPrivateDomains: false }) !== hint.id)
      return null;
    const base = `https://${hint.id}/.well-known/sci/keys/${p.manifest.public_key.x}.json`;
    const raw = await transport.get(base, 65536, false),
      sig = await transport.get(base + ".sig", 64, false);
    const o = record(raw, sig, "claim", {
      expected_public_key_x: p.manifest.public_key.x,
      requested_account: hint,
      now: new Date().toISOString(),
      known_revocation: false,
      retrieved_from_account_location: true,
    });
    return {
      id: hash(raw),
      public_key: o.public_key,
      account_type: hint.type,
      account_id: hint.id,
      record: raw,
      signature: sig,
      expires: o.expires,
      qualifying: true,
    };
  } catch {
    return null;
  }
}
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
      ) {
        const state = await store.state(match[1]);
        if (match[2] === "state") return json(state);
        if (match[2] === "access")
          return state.blocked
            ? error("blocked", 410)
            : json({ blocked: false });
        if (match[2] === "sources")
          return json({ descriptors: state.blocked ? [] : state.descriptors });
        const proofs = await store.proofs(match[1]);
        return proofs
          ? new Response(proofs as BodyInit, {
              headers: {
                "content-type": "application/octet-stream",
                "cache-control": "no-store",
                "access-control-allow-origin": "*",
              },
            })
          : error("not_found", 404);
      }
      if (
        request.method === "GET" &&
        (match = /^\/api\/prefix\/([0-9a-f]{12,63})$/.exec(path))
      )
        return json(await store.prefix(match[1]));
      if (
        request.method === "GET" &&
        (match =
          /^\/api\/keys\/([A-Za-z0-9_-]{43})\/revocation\/(revocation\.json(?:\.sig(?:\.tsr)?)?)$/.exec(
            path,
          ))
      ) {
        const raw = await store.revocation(match[1], match[2]);
        return raw
          ? new Response(raw as BodyInit, {
              headers: {
                "content-type":
                  match[2] === "revocation.json"
                    ? "application/json"
                    : "application/octet-stream",
                "cache-control": "no-store",
                "access-control-allow-origin": "*",
              },
            })
          : error("not_found", 404);
      }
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
      if (path === "/api/submit/publication") {
        if (
          !request.headers.get("content-type")?.startsWith("application/json")
        )
          return error("content_type", 400);
        const o = parseJSON(raw);
        keys(o, ["id", "descriptors"], ["account"]);
        if (
          !validID(o.id) ||
          !Array.isArray(o.descriptors) ||
          !o.descriptors.length ||
          o.descriptors.length > 8 ||
          !o.descriptors.every((s: unknown) => typeof s === "string") ||
          new Set(o.descriptors).size !== o.descriptors.length
        )
          throw new Invalid("submission fields");
        for (const d of o.descriptors) externalURL(d);
        const token = crypto.randomUUID();
        if (!(await store.acquire(o.id, token, ip))) {
          const r = error("busy", 429);
          r.headers.set("retry-after", "1");
          return r;
        }
        try {
          if ((await store.state(o.id)).blocked)
            return error("policy_refused", 403);
          let verified: Publication | undefined;
          const passed: string[] = [];
          const failures: ObjectValue[] = [];
          for (const d of o.descriptors) {
            try {
              const p = await retrieve(transport, d, o.id);
              if (!p.baseline) return error("not_baseline", 403);
              verified = p;
              passed.push(d);
            } catch (e) {
              failures.push({
                descriptor: d,
                error: e instanceof Invalid ? "invalid" : "unavailable",
              });
            }
          }
          if (!verified)
            return error(
              failures.every((f) => f.error === "invalid")
                ? "verification_failed"
                : "sources_unavailable",
              failures.every((f) => f.error === "invalid") ? 422 : 503,
            );
          const evidence =
            o.account &&
            !(await store.revocation(
              verified.manifest.public_key.x,
              "revocation.json",
            ))
              ? await claim(transport, o.account, verified)
              : null;
          // Derived target keys are stored separately from signed sci.json bytes.
          verified.metadata = {
            ...verified.metadata,
            citations: (verified.metadata.citations ?? []).map(
              (c: ObjectValue) => ({ ...c, target_key: citationKey(c.target) }),
            ),
          };
          const result = await store.admit(
            verified,
            passed,
            evidence ? [evidence] : [],
            token,
          );
          const status = result.new_admission ? 201 : 200;
          delete result.new_admission;
          return json(
            {
              ...result,
              publication_url: "https://sciscape.io/p/" + o.id,
              source_failures: failures,
            },
            status,
          );
        } finally {
          await store.release(o.id, token);
        }
      }
      if (path === "/api/submit/key_revocation") {
        const form = await new Request(request.url, {
          method: "POST",
          headers: request.headers,
          body: raw,
        }).formData();
        for (const k of form.keys())
          if (
            ![
              "revocation.json",
              "revocation.json.sig",
              "revocation.json.sig.tsr",
            ].includes(k) ||
            form.getAll(k).length !== 1
          )
            throw new Invalid("multipart fields");
        const a = form.get("revocation.json"),
          b = form.get("revocation.json.sig");
        if (!(a instanceof File) || !(b instanceof File))
          throw new Invalid("revocation files required");
        const recordBytes = new Uint8Array(await a.arrayBuffer()),
          sig = new Uint8Array(await b.arrayBuffer()),
          o = parseJSON(recordBytes);
        record(recordBytes, sig, "revocation", {
          expected_public_key_x: o?.public_key?.x,
        });
        await store.revoke(o.public_key.x, recordBytes, sig);
        return json({ x: o.public_key.x, status: "revoked" });
      }
      if (path === "/api/submit/timestamp") {
        const form = await new Request(request.url, {
          method: "POST",
          headers: request.headers,
          body: raw,
        }).formData();
        for (const k of form.keys())
          if (
            !["id", "manifest.json.sig.tsr"].includes(k) ||
            form.getAll(k).length !== 1
          )
            throw new Invalid("timestamp multipart fields");
        const id = form.get("id"),
          file = form.get("manifest.json.sig.tsr");
        if (!validID(id) || !(file instanceof File))
          throw new Invalid("timestamp fields");
        if (!(await store.timestampSignature(id)))
          return error("not_found", 404);
        const { retain } = await import("./timestamps.js");
        const result = await retain(
          store,
          transport,
          id,
          new Uint8Array(await file.arrayBuffer()),
        );
        return result.retained_count
          ? json(result)
          : error("no_trusted_timestamp", 422);
      }
      if (path === "/api/submit/report") {
        const o = parseJSON(raw);
        keys(o, ["id", "kind", "reason"], ["descriptor"]);
        if (
          !validID(o.id) ||
          !["content", "mirror_failure"].includes(o.kind) ||
          typeof o.reason !== "string" ||
          !o.reason.trim() ||
          o.reason.length > 2500
        )
          throw new Invalid("report fields");
        if (
          (o.kind === "mirror_failure" && typeof o.descriptor !== "string") ||
          (o.kind === "content" && "descriptor" in o)
        )
          throw new Invalid("report descriptor");
        return json(
          {
            report_id: await store.report(
              o.id,
              o.kind,
              o.descriptor ?? null,
              o.reason,
            ),
          },
          202,
        );
      }
      return error("unsupported_capability", 404);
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
