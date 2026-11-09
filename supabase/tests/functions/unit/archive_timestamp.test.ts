import { assert, assertEquals } from "@std/assert";
import { archiveTimestampUrls, readArchiveProof } from "../../../functions/_shared/archive-timestamp.ts";
import type { Deps } from "../../../functions/_shared/config.ts";
import { LIMITS } from "../../../functions/_shared/policy.ts";
import { parseArchiveDescriptor } from "../../../functions/_shared/sci.ts";
import { corpusMinimal, fixture } from "../helpers/fixtures.ts";
import { testConfig } from "../helpers/harness.ts";

const descriptor = (value: Record<string, string>) =>
  parseArchiveDescriptor(new TextEncoder().encode(JSON.stringify(value)));

const bundle = corpusMinimal();
const pub = {
  digest: bundle.id,
  descriptor: descriptor({
    schema: "sci-archive/0.1",
    entry_url: "https://archive.test/files/{id}/{+path}",
    bundle_url: "https://archive.test/bundles/{id}.zip?download=1",
  }),
};
const urls = archiveTimestampUrls(pub);
const config = testConfig();
const deps = (fetch: Deps["fetch"]): Deps => ({ fetch, config, now: () => new Date() } as Deps);

Deno.test("timestamp routes prefer entry, derive ZIP sibling and preserve query", () => {
  assertEquals(urls, [
    `https://archive.test/files/${bundle.id}/manifest.json.sig.tsr`,
    `https://archive.test/bundles/${bundle.id}.tsr?download=1`,
  ]);
  assertEquals(
    archiveTimestampUrls({
      ...pub,
      descriptor: descriptor({
        schema: "sci-archive/0.1",
        bundle_url: "https://archive.test/download/{id}",
      }),
    }),
    [],
  );
});

for (const failure of ["missing", "invalid", "oversized", "unavailable"]) {
  Deno.test(`entry ${failure} falls back to verified bundle timestamp`, async () => {
    const seen: string[] = [];
    let cancelled = false;
    const d = deps((url) => {
      seen.push(url);
      if (url === urls[1]) return Promise.resolve(new Response(fixture("timestamp/one.tsr")));
      if (failure === "unavailable") return Promise.reject(new Error("network failure"));
      if (failure === "missing") return Promise.resolve(new Response(null, { status: 404 }));
      if (failure === "oversized") {
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new Uint8Array(LIMITS.timestampFileBytes + 1));
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
        );
      }
      return Promise.resolve(new Response("not a timestamp"));
    });
    const proof = await readArchiveProof(d, pub, bundle.signature, new AbortController().signal);
    assert(proof);
    assertEquals(seen, urls);
    if (failure === "oversized") assert(cancelled);
  });
}

Deno.test("valid entry avoids a second network request; signature mismatch is ignored", async () => {
  const seen: string[] = [];
  const d = deps((url) => {
    seen.push(url);
    return Promise.resolve(new Response(fixture("timestamp/one.tsr")));
  });
  assert(await readArchiveProof(d, pub, bundle.signature, new AbortController().signal));
  assertEquals(seen.length, 1);
  assertEquals(await readArchiveProof(d, pub, new Uint8Array(64), new AbortController().signal), null);
  assertEquals(seen.length, 3);
});

Deno.test("untrusted archive proofs are not imported", async () => {
  const d = deps(() => Promise.resolve(new Response(fixture("timestamp/one.tsr"))));
  const untrusted = { ...d, config: { ...config, timestampTrust: { ...config.timestampTrust, trustAnchors: [] } } };
  assertEquals(await readArchiveProof(untrusted, pub, bundle.signature, new AbortController().signal), null);
});

Deno.test("stalled headers time out and fallback; stalled body is cancelled", async () => {
  let cancelled = false;
  const d = deps((url) => {
    if (url === urls[0]) return new Promise<Response>(() => {});
    return Promise.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );
  });
  const start = performance.now();
  assertEquals(await readArchiveProof(d, pub, bundle.signature, new AbortController().signal, 20), null);
  assert(performance.now() - start < 1000);
  assert(cancelled);
});

Deno.test("parent cancellation does not start a fallback fetch", async () => {
  const parent = new AbortController();
  let calls = 0;
  const d = deps(() => {
    calls++;
    parent.abort();
    return Promise.reject(new Error("cancelled"));
  });
  assertEquals(await readArchiveProof(d, pub, bundle.signature, parent.signal), null);
  assertEquals(calls, 1);
});

Deno.test("malformed optional bundle URL preserves a usable entry timestamp", async () => {
  const broken = {
    ...pub,
    descriptor: descriptor({
      schema: "sci-archive/0.1",
      entry_url: "https://archive.test/files/{id}/{+path}",
      bundle_url: "https://archive.test:99999/bundles/{id}.zip",
    }),
  };
  assertEquals(archiveTimestampUrls(broken), [urls[0]]);
  const d = deps(() => Promise.resolve(new Response(fixture("timestamp/one.tsr"))));
  assert(await readArchiveProof(d, broken, bundle.signature, new AbortController().signal));
});

Deno.test("declared oversized sidecar is cancelled before reading and falls back", async () => {
  let cancelled = false;
  const d = deps((url) =>
    Promise.resolve(
      url === urls[0]
        ? new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          {
            headers: { "content-length": String(LIMITS.timestampFileBytes + 1) },
          },
        )
        : new Response(fixture("timestamp/one.tsr")),
    )
  );
  assert(await readArchiveProof(d, pub, bundle.signature, new AbortController().signal));
  assert(cancelled);
});
