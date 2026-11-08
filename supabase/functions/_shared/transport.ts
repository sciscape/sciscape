/** DNS is resolved, checked and pinned to the TLS connection. Redirects are revalidated. */
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP, BlockList } from "node:net";
import { Invalid, Incomplete } from "@sci/protocol";
export interface Transport {
  get(url: string, limit?: number, redirects?: boolean): Promise<Uint8Array>;
  post?(url: string, body: Uint8Array, limit?: number): Promise<Uint8Array>;
}
const globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");
const reservedIPv6 = new BlockList();
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reservedIPv6.addSubnet(address, prefix, "ipv6");
export function publicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 192 && b === 0) ||
      (a === 198 && b === 51) ||
      (a === 203 && b === 0)
    );
  }
  // Numeric subnet comparisons also reject expanded/zero-padded spellings.
  return (
    isIP(ip) === 6 &&
    globalIPv6.check(ip, "ipv6") &&
    !reservedIPv6.check(ip, "ipv6")
  );
}
export function externalURL(value: string): URL {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Invalid("absolute HTTPS URL required");
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.hash ||
    (u.port && u.port !== "443") ||
    u.hostname.endsWith(".")
  )
    throw new Invalid("external URL policy");
  return u;
}
export class SafeTransport implements Transport {
  private deadline: number;
  constructor(timeout = 120000) {
    this.deadline = Date.now() + timeout;
  }
  async get(
    value: string,
    limit = 67108864,
    redirects = true,
  ): Promise<Uint8Array> {
    return this.perform(value, limit, redirects);
  }
  async post(
    value: string,
    body: Uint8Array,
    limit = 1048576,
  ): Promise<Uint8Array> {
    return this.perform(value, limit, false, body);
  }
  private async perform(
    value: string,
    limit: number,
    redirects: boolean,
    body?: Uint8Array,
  ): Promise<Uint8Array> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const u = externalURL(value),
        remaining = this.deadline - Date.now();
      if (remaining <= 0) throw new Incomplete("retrieval deadline");
      let dnsTimer: ReturnType<typeof setTimeout> | undefined;
      const records = await Promise.race([
        lookup(u.hostname.replace(/^\[|\]$/g, ""), {
          all: true,
          verbatim: true,
        }),
        new Promise<never>((_resolve, reject) => {
          dnsTimer = setTimeout(
            () => reject(new Incomplete("DNS deadline")),
            Math.min(remaining, 30000),
          );
        }),
      ]).finally(() => clearTimeout(dnsTimer));
      if (!records.length || records.some((r) => !publicAddress(r.address)))
        throw new Invalid("private network destination");
      const pinned = records[0];
      const result = await new Promise<{ data: Uint8Array; location?: string }>(
        (resolve, reject) => {
          const req = request(
            u,
            {
              method: body ? "POST" : "GET",
              agent: false,
              family: pinned.family,
              timeout: Math.min(this.deadline - Date.now(), 30000),
              lookup: (_host, _options, cb) =>
                cb(null, pinned.address, pinned.family),
              headers: {
                "Accept-Encoding": "identity",
                "User-Agent": "Sciscape/0.1",
                ...(body
                  ? { "Content-Type": "application/timestamp-query" }
                  : {}),
              },
            },
            (res) => {
              if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
                res.resume();
                resolve({
                  data: new Uint8Array(),
                  location: res.headers.location ?? "",
                });
                return;
              }
              if (res.statusCode !== 200) {
                res.resume();
                reject(new Incomplete("source unavailable"));
                return;
              }
              if (
                res.headers["content-encoding"] &&
                res.headers["content-encoding"] !== "identity"
              ) {
                res.resume();
                reject(new Invalid("encoded source response"));
                return;
              }
              const chunks: Buffer[] = [];
              let size = 0;
              res.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > limit || Date.now() > this.deadline) {
                  res.destroy();
                  reject(new Incomplete("retrieval budget"));
                } else chunks.push(chunk);
              });
              res.on("end", () => resolve({ data: Buffer.concat(chunks) }));
              res.on("error", reject);
            },
          );
          const deadlineTimer = setTimeout(
            () => req.destroy(new Incomplete("retrieval deadline")),
            Math.max(1, this.deadline - Date.now()),
          );
          req.on("close", () => clearTimeout(deadlineTimer));
          req.on("timeout", () =>
            req.destroy(new Incomplete("source timeout")),
          );
          req.on("error", reject);
          req.end(body);
        },
      );
      if (result.location !== undefined) {
        if (!redirects) throw new Invalid("redirects prohibited");
        value = new URL(result.location, u).href;
        continue;
      }
      return result.data;
    }
    throw new Incomplete("redirect limit");
  }
}
