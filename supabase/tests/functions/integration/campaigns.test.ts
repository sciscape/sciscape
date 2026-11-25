import { assertEquals } from "@std/assert";
import { publicJwkFromSeed, signEd25519 } from "../../../functions/_shared/sci.ts";
import { sqlArg } from "../../../functions/_shared/db.ts";
import { createHandler } from "../../../functions/submit-campaign/handler.ts";
import { SKIP_DB } from "../helpers/db.ts";
import { daysFromNow, seedFrom, signClaim } from "../helpers/fixtures.ts";
import { freshIp, hostDomainClaim, multipartRequest, setup } from "../helpers/harness.ts";

Deno.test("campaign HTTP submission verifies claims, signatures, retries and concurrent revisions", {
  ignore: SKIP_DB,
  sanitizeResources: false,
  sanitizeOps: false,
}, async () => {
  const h = await setup();
  try {
    const seed = seedFrom("campaign orchestrator");
    const key = publicJwkFromSeed(seed);
    const account = { type: "domain", id: "orchestrator.example" };
    hostDomainClaim(h.hosts, account.id, signClaim(seed, account, daysFromNow(30)));
    const handler = createHandler(() => h.deps);
    const snapshot = (revision: number, summary = "No results yet.") =>
      new TextEncoder().encode(JSON.stringify({
        schema: "sciscape-campaign/0.1",
        public_key: key,
        slug: "missing-data",
        revision,
        title: "Missing data",
        question: "Which estimators work?",
        summary,
        status: "active",
        publications: [],
      }));
    const send = async (revision: number, summary?: string, tamper = false, hint = account) => {
      await h.tdb.admin`delete from sciscape_private.rate_limits`;
      const bytes = snapshot(revision, summary);
      const sig = signEd25519(seed, bytes);
      if (tamper) sig[0] ^= 1;
      return handler(
        multipartRequest("submit-campaign", [["campaign.json", bytes], ["campaign.json.sig", sig], [
          "account.json",
          JSON.stringify(hint),
        ]], freshIp()),
      );
    };
    assertEquals((await send(1, undefined, true)).status, 422, "forged signature rejected");
    assertEquals((await send(1, undefined, false, { type: "domain", id: "sub.orchestrator.example" })).status, 400);
    const first = await send(1);
    assertEquals(first.status, 201, await first.clone().text());
    const receipt = await first.json();
    assertEquals(receipt.path, `/campaigns/${receipt.id}`);
    assertEquals((await send(1)).status, 200, "exact retry");
    assertEquals((await send(1, "Different content")).status, 409);
    assertEquals((await send(3)).status, 409, "cannot skip revisions");
    const [claim] = await h.tdb.admin`select id from sciscape_private.account_claims where key_x = ${key.x}`;
    const record = (summary: string) => {
      const bytes = snapshot(2, summary);
      return h.deps.db.call<{ http_status: number }>("record_campaign", [
        sqlArg.bytea(bytes),
        sqlArg.bytea(signEd25519(seed, bytes)),
        sqlArg.bigintArray([String(claim.id)]),
        sqlArg.inet(freshIp()),
      ]);
    };
    const competing = await Promise.all([record("First update"), record("Competing update")]);
    assertEquals(competing.map((r) => r.http_status).sort(), [201, 409], "exactly one concurrent next revision wins");
    assertEquals((await send(1)).status, 200, "retry after a newer update");
    const [current] = await h.tdb.admin`select * from sciscape_catalog_v1.campaigns where id = ${receipt.id}`;
    assertEquals(current.revision, 2);
    const history = await h.tdb
      .admin`select record_base64, signature_base64 from sciscape_catalog_v1.campaign_updates where id = ${receipt.id}`;
    assertEquals(history.length, 2);
    assertEquals(
      (await handler(new Request("https://functions.test/submit-campaign", { method: "POST" }))).status,
      401,
    );
    h.hosts.set(`https://${account.id}/.well-known/sci/keys/${key.x}.json`, { status: 404, body: "gone" });
    assertEquals((await send(3)).status, 422, "missing claim cannot authorize an update");
    const [hidden] = await h.tdb.admin`select count(*) from sciscape_catalog_v1.campaigns where id = ${receipt.id}`;
    assertEquals(Number(hidden.count), 0, "definitively invalidated evidence hides campaign");
  } finally {
    await h.close();
  }
});
