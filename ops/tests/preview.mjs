// Local visual fixture harness; never used for deployment.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { handle } from "../../web/src/worker.ts";
const sample = {
  id: "a".repeat(64),
  title: "A reproducible record of a small discovery",
  abstract:
    "Research gains value when the evidence travels with it. This local demonstration shows a signed publication whose files can be verified independently of the archive that hosts them.",
  accepted_at: "2026-11-07T12:00:00Z",
  public_key: { x: "ExampleSignerKeyForLocalPreview" },
  categories: [{ scheme: "arxiv", code: "cs.LG" }],
  citing_publications: 3,
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const value = String(url);
  if (value.startsWith("https://preview.supabase.invalid/rest/v1/"))
    return Response.json(
      value.includes("/totals")
        ? [{ publications: 1, citations: 3 }]
        : [sample],
    );
  return originalFetch(url, init);
};
const env = {
  PUBLIC_ORIGIN: "http://127.0.0.1:8788",
  SUPABASE_URL: "https://preview.supabase.invalid",
  SUPABASE_ANON_KEY: "local-fixture",
  GATEWAY_SECRET: "local-fixture",
  ASSETS: {
    async fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      if (!["reader.js", "style.css"].includes(name))
        return new Response("Not found", { status: 404 });
      return new Response(
        await readFile(new URL("../../web/public/" + name, import.meta.url)),
        {
          headers: {
            "content-type": name.endsWith(".js")
              ? "application/javascript"
              : "text/css",
          },
        },
      );
    },
  },
};
createServer(async (req, res) => {
  try {
    const response = await handle(
      new Request("http://127.0.0.1:8788" + req.url, { method: req.method }),
      env,
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(500);
    res.end();
  }
}).listen(8788, "127.0.0.1", () =>
  console.log("Local preview http://127.0.0.1:8788"),
);
