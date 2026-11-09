/** Optional archive proofs: bounded discovery, independently verified for this signature. */
import type { Deps } from "./config.ts";
import { LIMITS } from "./policy.ts";
import { type RemotePublication, routes, toHex, verifyTimestampFile } from "./sci.ts";
import { trustOptions, trustResult, tsaLabel } from "./timestamps.ts";

export interface PublicationProof {
  at: Date;
  /** One verified proof, in the format accepted by record_submission. */
  record: {
    proof: string;
    gen_time: string;
    tsa: string;
    trust_result: Record<string, unknown>;
  };
}

export function archiveTimestampUrls(pub: Pick<RemotePublication, "descriptor" | "digest">): string[] {
  const urls: string[] = [];
  const entry = routes.entry(pub.descriptor, pub.digest, "manifest.json.sig.tsr");
  if (entry) urls.push(entry);
  const bundle = routes.bundle(pub.descriptor, pub.digest);
  if (bundle) {
    try {
      const url = new URL(bundle);
      // Local SCI archives store <id>.tsr beside <id>.zip. Do not guess for
      // extensionless download APIs; preserve any query on the expanded route.
      if (url.pathname.endsWith(".zip")) {
        url.pathname = url.pathname.slice(0, -4) + ".tsr";
        urls.push(url.toString());
      }
    } catch {
      // A malformed optional bundle route must not discard a usable entry URL.
    }
  }
  return [...new Set(urls)];
}

async function sidecar(deps: Deps, url: string, parent: AbortSignal, timeoutMs: number): Promise<Uint8Array | null> {
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const timer = setTimeout(() => controller.abort(new Error("Archive timestamp lookup timed out")), timeoutMs);
  const read = async (): Promise<Uint8Array | null> => {
    signal.throwIfAborted();
    // deps.fetch enforces HTTPS, DNS/redirect SSRF checks and credential stripping.
    const res = await deps.fetch(url, { signal });
    const declared = Number(res.headers.get("content-length"));
    if (signal.aborted || res.status !== 200 || declared > LIMITS.timestampFileBytes) {
      void res.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!res.body) return null;
    const reader = res.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > LIMITS.timestampFileBytes) {
          cancel();
          return null;
        }
        chunks.push(value);
      }
      signal.throwIfAborted();
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  };
  try {
    return await Promise.race([read(), aborted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

/** Try entry first, then ZIP sibling on absence, transport failure or invalid proof.
 * At most two 2-second lookups, 256 KiB each, and the existing 16-proof verification
 * budget. Retain the earliest usable proof in the first successful sidecar.
 */
export async function readArchiveProof(
  deps: Deps,
  pub: Pick<RemotePublication, "descriptor" | "digest">,
  signature: Uint8Array,
  signal: AbortSignal,
  timeoutMs = 2000,
): Promise<PublicationProof | null> {
  for (const url of archiveTimestampUrls(pub)) {
    if (signal.aborted) break;
    try {
      const file = await sidecar(deps, url, signal, timeoutMs);
      if (!file) continue;
      const result = await verifyTimestampFile(file, signature, trustOptions(deps.config.timestampTrust, deps.now()));
      const proof = result.proofs.filter((p) =>
        p.result === "verified" && p.genTime && p.bytes <= LIMITS.tsaResponseBytes
      )
        .sort((a, b) => Date.parse(a.genTime!) - Date.parse(b.genTime!))[0];
      if (!proof) continue;
      return {
        at: new Date(proof.genTime!),
        record: {
          proof: toHex(file.slice(proof.offset, proof.offset + proof.bytes)),
          gen_time: proof.genTime!,
          tsa: tsaLabel(proof) || "unknown",
          trust_result: trustResult(deps, proof),
        },
      };
    } catch {
      // Optional sidecars never turn a valid publication into a refusal.
    }
  }
  return null;
}
