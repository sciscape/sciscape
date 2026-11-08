import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, type Env } from "../src/worker.js";
import { escape } from "../src/html.js";
const env: Env = {
  PUBLIC_ORIGIN: "https://sciscape.io",
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "",
  GATEWAY_SECRET: "",
  ASSETS: { fetch: async () => new Response("asset") },
};
test("discovery uses public origin and baseline policy is explicit", async () => {
  const r = await handle(
    new Request("https://test/.well-known/sci/index.json"),
    env,
  );
  const d = (await r.json()) as any;
  assert.equal(d.schema, "sci-index/0.1");
  assert.equal(d.submit_url, "https://sciscape.io/api/submit/publication");
});
test("local reader works without backend and never triggers online checks", async () => {
  const r = await handle(new Request("https://test/reader"), env);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-robots-tag"), "noindex");
  assert.match(await r.text(), /local-file/);
});
test("unknown moderation state fails closed on public and explicit-archive readers", async () => {
  for (const path of [
    "/p/" + "a".repeat(64),
    "/reader?sha=" +
      "a".repeat(64) +
      "&archive=https://example.org/archive.json",
    "/",
  ])
    assert.equal(
      (await handle(new Request("https://test" + path), env)).status,
      503,
    );
});
test("reject reader duplicate IDs and catalog writes", async () => {
  assert.equal(
    (await handle(new Request("https://test/reader?sha=a&sha=b"), env)).status,
    400,
  );
  assert.equal(
    (
      await handle(
        new Request("https://test/api/catalog/publications", {
          method: "POST",
        }),
        env,
      )
    ).status,
    405,
  );
});
test("publisher values are escaped", () => {
  assert.equal(
    escape('<img src=x onerror="alert(1)">'),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;",
  );
});

test("catalog proxy preserves range pagination and catalog native headers", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("range"), "20-39");
    assert.equal(headers.get("range-unit"), "items");
    assert.equal(headers.get("prefer"), "count=exact");
    assert.equal(headers.get("accept-profile"), "sciscape_catalog_v1");
    return new Response("[]", {
      status: 206,
      headers: { "content-range": "20-39/50", "range-unit": "items" },
    });
  };
  try {
    const response = await handle(
      new Request("https://test/api/catalog/publications", {
        headers: {
          Range: "20-39",
          "Range-Unit": "items",
          Prefer: "count=exact",
        },
      }),
      { ...env, SUPABASE_URL: "https://db.example", SUPABASE_ANON_KEY: "test" },
    );
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "20-39/50");
  } finally {
    globalThis.fetch = original;
  }
});

test("catalog rows show the chosen citation period and escaped evidence", async () => {
  const { row } = await import("../src/html.js");
  const html = row(
    {
      id: "a".repeat(64),
      title: "T",
      abstract: "A".repeat(400),
      public_key: { x: "key" },
      citing_publications: 10,
      citing_publications_24h: 2,
      current_accounts: [{ type: "domain", id: "<img>" }],
      admission_accounts: [],
    },
    "citing_publications_24h",
  );
  assert.match(html, /2 citing publications/);
  assert.match(html, /abstract-details/);
  assert.match(html, /&lt;img&gt;/);
  assert.doesNotMatch(html, /<img>/);
});
