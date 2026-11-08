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
