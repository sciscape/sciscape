import { assertEquals } from "@std/assert";
import type { Deps } from "../../../functions/_shared/config.ts";
import { type Db, SettingsCache } from "../../../functions/_shared/db.ts";
import { createHandler } from "../../../functions/read-publication/handler.ts";
import { corpusMinimal } from "../helpers/fixtures.ts";
import { GATEWAY_SECRET, quietLog, testConfig } from "../helpers/harness.ts";

const bundle = corpusMinimal();
const descriptor = "https://archive.example.org/archive.json";

function setup(
  options: {
    state?: string;
    tamper?: boolean;
    blockAfterRead?: boolean;
    removeSource?: boolean;
    mirrors?: boolean;
  } = {},
) {
  let stateReads = 0;
  let sourceReads = 0;
  const fetched: string[] = [];
  const descriptors = options.mirrors ? [descriptor, "https://backup.example.org/archive.json"] : [descriptor];
  const db: Db = {
    call<T>(fn: string): Promise<T> {
      if (fn === "publication_page_state") {
        stateReads++;
        return Promise.resolve(
          {
            state: options.blockAfterRead && stateReads > 1 ? "blocked" : options.state ?? "catalog",
          } as T,
        );
      }
      if (fn === "lookup_sources") {
        sourceReads++;
        return Promise.resolve(
          {
            descriptors: options.removeSource && sourceReads > 1 ? [] : descriptors,
          } as T,
        );
      }
      throw new Error(`Unexpected database function: ${fn}`);
    },
    rows<T>(): Promise<T[]> {
      throw new Error("Unexpected rows call");
    },
  };
  const deps: Deps = {
    db,
    settings: new SettingsCache(db),
    config: testConfig(),
    log: quietLog,
    now: () => new Date(),
    fetch: (url) => {
      fetched.push(url);
      const parsed = new URL(url);
      if (parsed.pathname === "/archive.json") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              schema: "sci-archive/0.1",
              entry_url: `${parsed.origin}/entries/{id}/{+path}`,
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );
      }
      const path = decodeURIComponent(
        parsed.pathname.split(`/entries/${bundle.id}/`)[1] ?? "",
      );
      let bytes = path === "manifest.json"
        ? bundle.manifest
        : path === "manifest.json.sig"
        ? bundle.signature
        : bundle.files.get(path);
      if (
        path === "README.md" &&
        (options.tamper ||
          (options.mirrors && parsed.hostname === "archive.example.org"))
      ) bytes = new TextEncoder().encode("Unverified proof");
      return Promise.resolve(
        new Response(bytes ? bytes as Uint8Array<ArrayBuffer> : null, {
          status: bytes ? 200 : 404,
        }),
      );
    },
  };
  return { handler: createHandler(() => deps), fetched };
}
function request(
  path = "README.md",
  body: Record<string, unknown> = {},
  secret = GATEWAY_SECRET,
) {
  return new Request("https://functions.test/read-publication", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sciscape-gateway-secret": secret,
    },
    body: JSON.stringify({ id: bundle.id, path, ...body }),
  });
}

Deno.test("read-publication returns the exact signed full manuscript and metadata", async () => {
  for (const path of ["README.md", "sci.json", "LICENSE"]) {
    const h = setup();
    const res = await h.handler(request(path));
    assertEquals(res.status, 200);
    assertEquals(
      new Uint8Array(await res.arrayBuffer()),
      bundle.files.get(path),
    );
  }
});
Deno.test("read-publication never returns changed README bytes and retries another registered archive", async () => {
  const broken = setup({ tamper: true });
  const res = await broken.handler(request());
  assertEquals(res.status, 503);
  assertEquals((await res.text()).includes("Unverified proof"), false);
  const fallback = setup({ mirrors: true });
  const good = await fallback.handler(request());
  assertEquals(good.status, 200);
  assertEquals(
    new Uint8Array(await good.arrayBuffer()),
    bundle.files.get("README.md"),
  );
});
Deno.test("read-publication checks visibility before and after retrieval", async () => {
  for (
    const [state, status] of [["blocked", 410], ["lookup_only", 404], [
      "unknown",
      404,
    ]] as const
  ) {
    const h = setup({ state });
    const res = await h.handler(request());
    assertEquals(res.status, status);
    await res.body?.cancel();
    assertEquals(h.fetched.length, 0);
  }
  for (const options of [{ blockAfterRead: true }, { removeSource: true }]) {
    const res = await setup(options).handler(request());
    assertEquals(res.status, options.blockAfterRead ? 410 : 503);
    await res.body?.cancel();
  }
});
Deno.test("read-publication requires the gateway and refuses paths or archive URLs supplied outside the contract", async () => {
  for (
    const [req, status] of [
      [request("README.md", {}, "wrong"), 401],
      [request("../secret"), 400],
      [request("README.md", { archive: "https://attacker.example" }), 400],
      [request("README.md", { id: "not-a-digest" }), 400],
    ] as const
  ) {
    const h = setup();
    const res = await h.handler(req);
    assertEquals(res.status, status);
    await res.body?.cancel();
    assertEquals(h.fetched.length, 0);
  }
  const absent = await setup().handler(request("files/unknown.txt"));
  assertEquals(absent.status, 404);
  await absent.body?.cancel();
});
