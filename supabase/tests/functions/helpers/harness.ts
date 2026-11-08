/** Integration harness: throwaway database + local hosts + handler deps. */
import { type Config, type Deps, splitPem } from "../../../functions/_shared/config.ts";
import { SettingsCache } from "../../../functions/_shared/db.ts";
import type { Logger } from "../../../functions/_shared/http.ts";
import { createTestDatabase, type TestDatabase } from "./db.ts";
import { fixtureText, type TestBundle } from "./fixtures.ts";
import { TestHosts } from "./server.ts";

export const GATEWAY_SECRET = "test-gateway-secret-0123456789";
export const CRON_SECRET = "test-cron-secret-0123456789";
export const CORPUS_TIME = new Date("2026-11-07T12:00:00Z");

export const quietLog: Logger = Deno.env.get("SCISCAPE_TEST_LOG")
  ? { error: (e, d) => console.error(e, d), info: () => {} }
  : { error: () => {}, info: () => {} };

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    gatewaySecret: GATEWAY_SECRET,
    cronSecret: CRON_SECRET,
    publicBaseUrl: "https://sciscape.test",
    timestampTrust: {
      trustAnchors: splitPem(fixtureText("pki/root.pem")),
      intermediates: [],
      crls: splitPem(fixtureText("pki/good.crl.pem")),
      revocationPolicy: "require_current_crl",
      verificationTime: () => CORPUS_TIME,
    },
    tsaUrl: "https://tsa.test/tsr",
    ...overrides,
  };
}

export interface Harness {
  readonly tdb: TestDatabase;
  readonly hosts: TestHosts;
  readonly deps: Deps;
  withConfig(overrides: Partial<Config>): Deps;
  close(): Promise<void>;
}

export async function setup(overrides: Partial<Config> = {}): Promise<Harness> {
  const tdb = await createTestDatabase();
  const hosts = new TestHosts();
  const make = (o: Partial<Config>): Deps => ({
    db: tdb.db,
    settings: new SettingsCache(tdb.db, 0),
    fetch: hosts.guardedFetch(),
    config: testConfig({ ...overrides, ...o }),
    log: quietLog,
    now: () => new Date(),
  });
  return {
    tdb,
    hosts,
    deps: make({}),
    withConfig: make,
    async close() {
      await hosts.close();
      await tdb.close();
    },
  };
}

/** Serve `bundle` from `https://<host>/` with a bundle_url (and optionally entry_url) descriptor. */
export function publishArchive(
  hosts: TestHosts,
  host: string,
  bundle: TestBundle,
  opts: { entry?: boolean } = {},
): string {
  const descriptor = `https://${host}/.well-known/sci/archive.json`;
  const d: Record<string, string> = { schema: "sci-archive/0.1", bundle_url: `https://${host}/bundles/{id}.zip` };
  if (opts.entry) {
    d.entry_url = `https://${host}/files/{id}/{+path}`;
    hosts.set(`https://${host}/files/${bundle.id}/manifest.json`, bundle.manifest);
    hosts.set(`https://${host}/files/${bundle.id}/manifest.json.sig`, bundle.signature);
    for (const [path, bytes] of bundle.files) hosts.set(`https://${host}/files/${bundle.id}/${path}`, bytes);
  }
  hosts.set(descriptor, JSON.stringify(d));
  hosts.set(`https://${host}/bundles/${bundle.id}.zip`, bundle.zip);
  return descriptor;
}

export function bundleUrl(host: string, bundle: TestBundle): string {
  return `https://${host}/bundles/${bundle.id}.zip`;
}

/** Host a key claim at the domain method location (§5.2.2). */
export function hostDomainClaim(
  hosts: TestHosts,
  domain: string,
  c: { claim: Uint8Array; signature: Uint8Array; x: string },
): void {
  hosts.set(`https://${domain}/.well-known/sci/keys/${c.x}.json`, c.claim);
  hosts.set(`https://${domain}/.well-known/sci/keys/${c.x}.json.sig`, c.signature);
}

export function gatewayHeaders(ip = "198.51.100.7", extra: Record<string, string> = {}): Record<string, string> {
  return { "x-sciscape-gateway-secret": GATEWAY_SECRET, "x-sciscape-client-ip": ip, ...extra };
}

export function jsonRequest(fn: string, body: unknown, ip?: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://functions.test/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...gatewayHeaders(ip), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Encode multipart/form-data with exact part bytes (repeated names allowed for tests). */
export function multipartBody(parts: [string, Uint8Array | string][]): { body: Uint8Array; contentType: string } {
  const boundary = "----sciscape-test-boundary-7d1f";
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const [name, value] of parts) {
    chunks.push(enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`,
    ));
    chunks.push(typeof value === "string" ? enc.encode(value) : value);
    chunks.push(enc.encode("\r\n"));
  }
  chunks.push(enc.encode(`--${boundary}--\r\n`));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const body = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    body.set(c, o);
    o += c.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

export function multipartRequest(fn: string, parts: [string, Uint8Array | string][], ip?: string): Request {
  const { body, contentType } = multipartBody(parts);
  return new Request(`http://functions.test/${fn}`, {
    method: "POST",
    headers: { "content-type": contentType, ...gatewayHeaders(ip) },
    body: body as Uint8Array<ArrayBuffer>,
  });
}

export function cronRequest(fn: string, secret = CRON_SECRET): Request {
  return new Request(`http://functions.test/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-sciscape-cron-secret": secret },
    body: "{}",
  });
}

let ipCounter = 10;
/** A fresh client IP per request so per-IP rate limits do not interfere. */
export function freshIp(): string {
  ipCounter++;
  return `203.0.113.${ipCounter % 250}`;
}
