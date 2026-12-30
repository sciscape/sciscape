import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { publicJwkFromSeed, sha256Hex, signEd25519 } from "../../../functions/_shared/sci.ts";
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
  assertEquals(verify(base), { keyX: key.x, id: "a".repeat(64), model: assessment.model });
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
      const estimates = { consequence: 3, surprise: 3, leverage: 3, insight: 3, wow: 3 };
      const finding = { id: "F1", claim: "Signal", source: "Table 1", evidence_quote: "Count was 14.", estimates };
      const details = {
        schema: "sciscape-rating-details/0.1",
        public_key: key,
        rating_id: first.id,
        findings: [finding],
        hook: "A signal",
        demonstration: "Show the counts",
        low_confidence: ["wow"],
      };
      const signed = (patch = {}, signer = seed) => {
        const raw = encode({ ...details, ...patch });
        return {
          record_base64: btoa(String.fromCharCode(...raw)),
          signature_base64: btoa(String.fromCharCode(...signEd25519(signer, raw))),
        };
      };
      const submit = (...items: unknown[]) => handler(jsonRequest("submit-rating", { details: items }, freshIp()));
      const read = () => db`select * from sciscape_catalog_v1.rating_details where rating_id=${first.id}`;
      const valid = signed();
      for (
        const patch of [
          { findings: [] },
          { findings: [finding, finding] },
          { findings: [{ ...finding, estimates: { ...estimates, wow: 5 } }] },
          { low_confidence: ["wow", "wow"] },
          { low_confidence: ["unknown"] },
          { extra: true },
          { hook: " " },
        ]
      ) assertEquals((await submit(signed(patch))).status, 422);
      assertEquals(
        (await submit({ ...valid, signature_base64: signed({ hook: "tampered" }).signature_base64 })).status,
        422,
      );
      assertEquals((await submit({ ...valid, record_base64: valid.record_base64 + " " })).status, 422);
      assertEquals((await submit(valid, valid)).status, 422);
      assertEquals((await submit(...Array(17).fill(valid))).status, 422);
      assertEquals(
        (await submit(signed({ findings: [{ ...finding, estimates: { ...estimates, wow: 1 } }] }))).status,
        422,
      );
      const other = seedFrom("another-rater");
      const otherKey = publicJwkFromSeed(other);
      const foreign = signed({ public_key: otherKey }, other);
      assertEquals((await submit(foreign)).status, 403);
      await db`insert into sciscape_private.rating_grants(key_x,rubric,rater_name)
        values (${otherKey.x}, 'discovery/0.1', 'Other')`;
      assertEquals((await submit(foreign)).status, 404);
      assertEquals((await submit(valid, signed({ rating_id: "0".repeat(64) }))).status, 404);
      assertEquals((await read()).length, 0);
      const response = await submit(valid);
      assertEquals(response.status, 200);
      const receipt = await response.json();
      assertEquals(await (await submit(valid)).json(), receipt);
      const [detail] = await read();
      assertEquals(receipt.items[0].id, detail.id);
      assertEquals(detail.details, details);
      assertEquals(detail.record_base64, valid.record_base64);
      assertEquals(detail.signature_base64, valid.signature_base64);
      assertEquals((await submit(signed({ hook: "Changed" }))).status, 409);
      await assertRejects(async () => {
        await db`delete from sciscape_private.rating_details`;
      });
      assertEquals((await send({ run_id: crypto.randomUUID() })).status, 409);
      assertEquals(
        (await send({ revision: 2, assessed_at: "2025-01-01T00:00:00Z" }))
          .status,
        201,
      );
      assertEquals((await send()).status, 409);
      const [latest] = await visible();
      assertEquals(latest.revision, 2);
      assertEquals((await read()).length, 0);
      assertEquals((await submit(valid)).status, 404);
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
      const batch = (await visible()).map((r) => signed({ rating_id: r.id }));
      assertEquals((await submit(...batch)).status, 200);
      assertEquals((await db`select * from sciscape_catalog_v1.rating_details`).length, 2);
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
      assertEquals((await submit(...batch)).status, 403);
      assertEquals((await db`select * from sciscape_catalog_v1.rating_details`).length, 0);
      assertEquals((await visible()).length, 0);
      await db`select sciscape_private.clear_block('key',${key.x},'resume','test')`;
      assertEquals((await visible()).length, 2);
      await db`update sciscape_private.rating_grants set retired_at=clock_timestamp() where key_x=${key.x}`;
      assertEquals((await send({ revision: 6 })).status, 403);
      assertEquals((await visible()).length, 2);
      assertEquals((await submit(...batch)).status, 403);
      await db`select sciscape_private.block('publication',${paper.id},'hidden','test')`;
      assertEquals((await visible()).length, 0);
      await db`select sciscape_private.clear_block('publication',${paper.id},'restored','test')`;
      await db`insert into sciscape_private.rating_grants(key_x, rubric, rater_name)
        values (${key.x},'discovery/0.1','New grant')`;
      assertEquals((await visible())[0].rater_name, "Discovery Rater");
      const revocation = encode({ schema: "sci-key-revocation/0.1", public_key: key });
      await db`select sciscape_private.record_revocation(${revocation}, ${signEd25519(seed, revocation)})`;
      const revoked = await send({ revision: 6 });
      const revokedDetails = await submit(...batch);
      assertEquals(revokedDetails.status, 403);
      assertEquals((await revokedDetails.json()).error.code, "revoked_key");
      assertEquals((await db`select * from sciscape_catalog_v1.rating_details`).length, 0);
      assertEquals(revoked.status, 403);
      assertEquals((await revoked.json()).error.code, "revoked_key");
      assertEquals((await visible()).length, 0);
    } finally {
      await h.close();
    }
  },
);

Deno.test("paired rating batches verify both signatures, roll back refusals and preserve receipts on retry", {
  ignore: SKIP_DB,
  sanitizeResources: false,
  sanitizeOps: false,
}, async () => {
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
    const submit = (body: unknown) => handler(jsonRequest("submit-rating", body, freshIp()));
    const make = (
      model: string,
      opts: { target?: string; wow?: number; signer?: Uint8Array; note?: string; hook?: string } = {},
    ) => {
      const signer = opts.signer ?? seed;
      const public_key = publicJwkFromSeed(signer);
      const raw = encode({
        ...base,
        public_key,
        target: "sci:sha256:" + (opts.target ?? paper.id),
        assessment: { ...assessment, model, note: opts.note },
      });
      const id = sha256Hex(raw);
      const detail = encode({
        schema: "sciscape-rating-details/0.1",
        public_key,
        rating_id: id,
        findings: [{
          id: "F1",
          claim: "Signal",
          source: "Table 1",
          evidence_quote: "Count was 14.",
          estimates: { consequence: 3, surprise: 3, leverage: 3, insight: 3, wow: opts.wow ?? 3 },
        }],
        hook: opts.hook ?? "A signal",
        demonstration: "Show counts",
        low_confidence: [],
      });
      const signed = (data: Uint8Array) => ({
        record_base64: btoa(String.fromCharCode(...data)),
        signature_base64: btoa(String.fromCharCode(...signEd25519(signer, data))),
      });
      return { rating: signed(raw), details: signed(detail), id, detailId: sha256Hex(detail) };
    };
    const pack = (...xs: ReturnType<typeof make>[]) => ({
      ratings: xs.map((x) => x.rating),
      details: xs.map((x) => x.details),
    });
    const a = make("a"), b = make("b");
    const items = pack(a, b);
    assertEquals((await submit(items)).status, 403);
    await db`insert into sciscape_private.rating_grants(key_x,rubric,rater_name) values (${key.x},'discovery/0.1','Test')`;
    for (
      const bad of [
        { ratings: [], details: [] },
        { ...items, ratings: null },
        { ...items, extra: true },
        { ...items, ratings: [a.rating] },
        { ...items, details: [b.details, a.details] },
        pack(a, a),
        pack(a, make("a", { note: "duplicate" })),
        pack(a, make("b", { signer: seedFrom("other") })),
        pack(...Array(17).fill(a)),
      ]
    ) {
      assertEquals((await submit(bad)).status, 422);
    }
    const badRating = await submit({
      ...items,
      ratings: [a.rating, { ...b.rating, signature_base64: a.rating.signature_base64 }],
    });
    assertEquals(badRating.status, 422);
    assertEquals((await badRating.json()).error.code, "invalid_rating");
    const badDetails = await submit({
      ...items,
      details: [a.details, { ...b.details, signature_base64: a.details.signature_base64 }],
    });
    assertEquals(badDetails.status, 422);
    assertEquals((await badDetails.json()).error.code, "invalid_rating_details");
    assertEquals((await submit(pack(a, make("b", { target: "f".repeat(64) })))).status, 404);
    const refused = await submit(pack(a, make("b", { wow: 1 })));
    assertEquals(refused.status, 422);
    assertEquals((await refused.json()).error.code, "score_mismatch");
    const counts = async () => [
      (await db`select id from sciscape_private.rating_events`).length,
      (await db`select id from sciscape_private.rating_details`).length,
    ];
    assertEquals(await counts(), [0, 0]);
    const xs = [a, b, ...Array.from({ length: 14 }, (_, i) => make("model-" + i))];
    const batch = pack(...xs);
    const responses = await Promise.all([submit(batch), submit(batch)]);
    assertEquals(responses.map((r) => r.status), [200, 200]);
    const first = await responses[0]!.json();
    assertEquals(await responses[1]!.json(), first);
    assertEquals(first.items.length, 16);
    for (const [i, x] of xs.entries()) {
      const receipt = first.items[i];
      assertEquals(receipt.rating.id, x.id);
      assertEquals(receipt.rating.revision, 1);
      assertEquals(receipt.details.rating_id, x.id);
      assertEquals(receipt.details.id, x.detailId);
      const [row] =
        await db`select r.accepted_at as summary_time,d.accepted_at as detail_time,r.record_base64 as summary,d.record_base64 as detail from sciscape_catalog_v1.ratings r join sciscape_catalog_v1.rating_details d on d.rating_id=r.id where r.id=${x.id}`;
      assertEquals(row.summary, x.rating.record_base64);
      assertEquals(row.detail, x.details.record_base64);
      assertEquals(row.summary_time.toISOString(), new Date(receipt.rating.accepted_at).toISOString());
      assertEquals(row.detail_time.toISOString(), new Date(receipt.details.accepted_at).toISOString());
    }
    const extra = make("extra");
    assertEquals((await submit(pack(extra, make("a", { note: "different" })))).status, 409);
    assertEquals((await submit(pack(extra, make("a", { hook: "different" })))).status, 409);
    assertEquals(await counts(), [16, 16]);
    assertEquals((await submit(pack(extra, a))).status, 200);
    assertEquals(await counts(), [17, 17]);
    await db`update sciscape_private.rating_grants set retired_at=clock_timestamp() where key_x=${key.x}`;
    assertEquals((await submit(batch)).status, 403);
  } finally {
    await h.close();
  }
});
