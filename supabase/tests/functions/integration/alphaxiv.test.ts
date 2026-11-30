import { assertEquals } from "@std/assert";
import { publicJwkFromSeed, sha256Hex, signEd25519 } from "../../../functions/_shared/sci.ts";
import { serveJson } from "../../../functions/_shared/http.ts";
import { handleAlphaXiv } from "../../../functions/submit-alphaxiv/handler.ts";
import { createHandler as publicationHandler } from "../../../functions/submit-publication/handler.ts";
import { SKIP_DB } from "../helpers/db.ts";
import { buildBundle, CORPUS_SEED, daysFromNow, seedFrom, signClaim } from "../helpers/fixtures.ts";
import { freshIp, hostDomainClaim, jsonRequest, multipartRequest, publishArchive, setup } from "../helpers/harness.ts";

Deno.test("AlphaXiv links require the catalog signer and matching public PDF bytes", {
  ignore: SKIP_DB,
  sanitizeResources: false,
  sanitizeOps: false,
}, async () => {
  const h = await setup();
  try {
    const publication = await buildBundle();
    const account = { type: "domain", id: "author.example" } as const;
    const descriptor = publishArchive(h.hosts, "archive.test", publication);
    hostDomainClaim(h.hosts, account.id, signClaim(CORPUS_SEED, account, daysFromNow(30)));
    const admitted = await publicationHandler(() => h.deps)(
      jsonRequest("submit-publication", { id: publication.id, descriptors: [descriptor], account }, freshIp()),
    );
    assertEquals(admitted.status, 201, await admitted.text());
    const pdf = new TextEncoder().encode("%PDF-link-fixture");
    let downloads = 0;
    const handler = serveJson((req) =>
      handleAlphaXiv(req, {
        ...h.deps,
        fetch: (url) => {
          downloads++;
          assertEquals(url, "https://pdfs.assets.alphaxiv.org/2611.sci-testv1.pdf");
          return Promise.resolve(new Response(pdf, { headers: { "content-type": "application/pdf" } }));
        },
      })
    );
    const send = (seed: Uint8Array, paper = "2611.sci-testv1", hash = sha256Hex(pdf), tamper = false) => {
      const record = new TextEncoder().encode(JSON.stringify({
        schema: "sciscape-alphaxiv-link/0.1",
        publication_id: publication.id,
        paper_id: paper,
        pdf_sha256: hash,
        key_x: publicJwkFromSeed(seed).x,
      }));
      return handler(multipartRequest("submit-alphaxiv", [
        ["link.json", record],
        ["link.json.sig", signEd25519(tamper ? seedFrom("other author") : seed, record)],
      ], freshIp()));
    };
    assertEquals((await send(seedFrom("other author"))).status, 403);
    assertEquals((await send(CORPUS_SEED, undefined, undefined, true)).status, 422);
    assertEquals(downloads, 0);

    assertEquals((await send(CORPUS_SEED, undefined, "0".repeat(64))).status, 422);
    assertEquals(downloads, 1);
    await h.tdb.admin`delete from sciscape_private.rate_limits where bucket like 'alphaxiv-signer:%'`;
    const first = await send(CORPUS_SEED);
    assertEquals(first.status, 200, await first.text());
    assertEquals((await send(CORPUS_SEED)).status, 200);
    assertEquals((await send(CORPUS_SEED, "2611.another-paperv1")).status, 409);
    assertEquals(downloads, 2);
  } finally {
    await h.close();
  }
});
