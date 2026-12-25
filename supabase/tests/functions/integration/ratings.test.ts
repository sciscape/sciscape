import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { publicJwkFromSeed, signEd25519 } from "../../../functions/_shared/sci.ts";
import { createHandler as publicationHandler } from "../../../functions/submit-publication/handler.ts";
import { createHandler, verifyRating } from "../../../functions/submit-rating/handler.ts";
import { SKIP_DB } from "../helpers/db.ts";
import { buildBundle, CORPUS_SEED, daysFromNow, seedFrom, signClaim } from "../helpers/fixtures.ts";
import { freshIp, hostDomainClaim, jsonRequest, multipartRequest, publishArchive, setup } from "../helpers/harness.ts";

const seed = seedFrom("discovery-rater");
const key = publicJwkFromSeed(seed);
const score = { score: 3, reason: "An informative control." };
const scores = {
  consequence: score,
  surprise: score,
  leverage: score,
  insight: score,
  wow: score,
};
const assessment = { rubric: "discovery/0.1", model: "test/model", scores };
const base = {
  schema: "sciscape-rating/0.1",
  target: `sci:sha256:${"a".repeat(64)}`,
  public_key: key,
  assessed_at: "2026-12-24T10:00:00.123Z",
  run_id: crypto.randomUUID(),
  revision: 1,
  assessment,
};
const encode = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

Deno.test("rating parser binds exact bytes, provenance, five independent scores and optional note", () => {
  const verify = (data: unknown) => {
    const bytes = encode(data);
    return verifyRating(bytes, signEd25519(seed, bytes));
  };
  assertEquals(verify(base), { keyX: key.x, id: "a".repeat(64) });
  verify({
    ...base,
    assessment: {
      ...assessment,
      note: "Uncertain prior.",
      scores: {
        ...scores,
        wow: { ...score, score: 4 },
        leverage: { ...score, score: 0 },
      },
    },
  });
  for (
    const patch of [
      { revision: 0 },
      { revision: 2147483648 },
      { target: "bad" },
      { assessed_at: "2026-02-30T01:00:00Z" },
      { run_id: "bad" },
      { value: 1 },
      { schema: "sciscape-vote/0.1" },
    ]
  ) assertThrows(() => verify({ ...base, ...patch }));
  for (
    const patch of [
      { model: " " },
      { model: "model\nname" },
      { model: "model " },
      { rubric: "other" },
      { note: "" },
      { note: "a".repeat(2001) },
      { scores: { ...scores, wow: { ...score, reason: "a".repeat(1001) } } },
      { scores: {} },
      { scores: { ...scores, extra: score } },
      { scores: { ...scores, wow: { ...score, reason: "" } } },
      { scores: { ...scores, wow: { ...score, weight: 2 } } },
      ...[-1, 5, 0.4, null, true, "3"].map((value) => ({
        scores: { ...scores, wow: { ...score, score: value } },
      })),
    ]
  ) {
    assertThrows(() => verify({ ...base, assessment: { ...assessment, ...patch } }));
  }
  assertThrows(() => verify(JSON.stringify(base).replace('"score":3', '"score":3,"score":1')));
  for (const token of ["3e0", "3.0", "-0"]) {
    assertThrows(() => verify(JSON.stringify(base).replace('"score":3', `"score":${token}`)));
  }
  assertThrows(() =>
    verifyRating(
      encode({ ...base, revision: 2 }),
      signEd25519(seed, encode(base)),
    )
  );
});

Deno.test(
  "authorized ratings preserve history, isolate models and respect retirement and moderation",
  {
    ignore: SKIP_DB,
    sanitizeResources: false,
    sanitizeOps: false,
  },
  async () => {
    const h = await setup();
    try {
      const db = h.tdb.admin;
      const paper = await buildBundle();
      const archive = publishArchive(h.hosts, "archive.test", paper);
      hostDomainClaim(
        h.hosts,
        "author.example",
        signClaim(
          CORPUS_SEED,
          { type: "domain", id: "author.example" },
          daysFromNow(30),
        ),
      );
      const admitted = await publicationHandler(() => h.deps)(
        jsonRequest("submit-publication", {
          id: paper.id,
          descriptors: [archive],
          account: { type: "domain", id: "author.example" },
        }, freshIp()),
      );
      assertEquals(admitted.status, 201, await admitted.text());
      const handler = createHandler(() => h.deps);
      const record = { ...base, target: `sci:sha256:${paper.id}` };
      const send = (patch: Record<string, unknown> = {}, tamper = false) => {
        const raw = encode({ ...record, ...patch });
        const sig = signEd25519(seed, raw);
        if (tamper) sig[0] ^= 1;
        return handler(
          multipartRequest("submit-rating", [["rating.json", raw], [
            "rating.json.sig",
            sig,
          ]], freshIp()),
        );
      };
      const visible = () => db`select * from sciscape_catalog_v1.ratings where publication_id=${paper.id}`;
      assertEquals((await send()).status, 403);
      await db`insert into sciscape_private.rating_grants(key_x,rubric,rater_name)
      values (${key.x}, 'discovery/0.1', 'Discovery Rater')`;
      assertEquals((await send({}, true)).status, 422);
      assertEquals((await send({ target: base.target })).status, 404);
      const pair = await Promise.all([send(), send()]);
      assertEquals(pair.map((r) => r.status).sort(), [200, 201]);
      const [first, retry] = await Promise.all(pair.map((r) => r.json()));
      assertEquals(first, retry);
      const [row] = await visible();
      assertEquals(row.id, first.id);
      assertEquals(row.key_x, key.x);
      assertEquals(row.rater_name, "Discovery Rater");
      assertEquals(row.run_id, base.run_id);
      assertEquals(row.assessed_at.toISOString(), base.assessed_at);
      assertEquals(
        row.accepted_at.toISOString(),
        new Date(first.accepted_at).toISOString(),
      );
      assertEquals(row.assessment, assessment);
      assertEquals(row.authorization_id, undefined);
      const bytes = Uint8Array.from(
        atob(row.record_base64),
        (c) => c.charCodeAt(0),
      );
      assertEquals(bytes, encode(record));
      verifyRating(
        bytes,
        Uint8Array.from(atob(row.signature_base64), (c) => c.charCodeAt(0)),
      );
      assertEquals((await send({ run_id: crypto.randomUUID() })).status, 409);
      assertEquals(
        (await send({ revision: 2, assessed_at: "2025-01-01T00:00:00Z" }))
          .status,
        201,
      );
      assertEquals((await send()).status, 409);
      const [latest] = await visible();
      assertEquals(latest.revision, 2);
      assertEquals(latest.supersedes_id, first.id);
      assertEquals(
        (await send({
          assessment: {
            ...assessment,
            model: "other",
            note: "Independent run.",
          },
        })).status,
        201,
      );
      assertEquals((await visible()).length, 2);
      const [count] = await db`select count(*) from sciscape_private.rating_events`;
      assertEquals(Number(count.count), 3);
      await assertRejects(async () => {
        await db`delete from sciscape_private.rating_events`;
      });
      const [pub] = await db`select vote_score from sciscape_catalog_v1.publications where id=${paper.id}`;
      assertEquals(Number(pub.vote_score), 0);
      // Both serial orders must converge to revision 4.
      const [lower, higher] = await Promise.all([send({ revision: 3 }), send({ revision: 4 })]);
      assertEquals([201, 409].includes(lower.status), true);
      assertEquals(higher.status, 201);
      assertEquals((await visible()).find((r) => r.model === assessment.model)?.revision, 4);
      const competing = await Promise.all([
        send({ revision: 5 }),
        send({ revision: 5, run_id: crypto.randomUUID() }),
      ]);
      assertEquals(competing.map((r) => r.status).sort(), [201, 409]);
      await db`select sciscape_private.block('key',${key.x},'pause','test')`;
      assertEquals((await send({ revision: 6 })).status, 403);
      assertEquals((await visible()).length, 0);
      await db`select sciscape_private.clear_block('key',${key.x},'resume','test')`;
      assertEquals((await visible()).length, 2);
      await db`update sciscape_private.rating_grants set retired_at=clock_timestamp() where key_x=${key.x}`;
      assertEquals((await send({ revision: 6 })).status, 403);
      assertEquals((await visible()).length, 2);
      await db`select sciscape_private.block('publication',${paper.id},'hidden','test')`;
      assertEquals((await visible()).length, 0);
      await db`select sciscape_private.clear_block('publication',${paper.id},'restored','test')`;
      await db`insert into sciscape_private.rating_grants(key_x, rubric, rater_name)
        values (${key.x},'discovery/0.1','New grant')`;
      assertEquals((await visible())[0].rater_name, "Discovery Rater");
      const revocation = encode({ schema: "sci-key-revocation/0.1", public_key: key });
      await db`select sciscape_private.record_revocation(${revocation}, ${signEd25519(seed, revocation)})`;
      const revoked = await send({ revision: 6 });
      assertEquals(revoked.status, 403);
      assertEquals((await revoked.json()).error.code, "revoked_key");
      assertEquals((await visible()).length, 0);
    } finally {
      await h.close();
    }
  },
);
