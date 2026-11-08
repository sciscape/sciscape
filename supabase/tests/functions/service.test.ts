import { runJob } from "../../functions/run-jobs/index.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { unzip, verify, parseJSON, hash } from "@sci/protocol";
import { Database } from "../../functions/_shared/store.js";
import { handler } from "../../functions/_shared/service.js";
import {
  publicAddress,
  externalURL,
} from "../../functions/_shared/transport.js";
const corpus = resolve(
  process.env.SCI_CORPUS ?? "../sci-dev/protocol/test-vectors/0.1",
);
const cat = JSON.parse(
  readFileSync(resolve(corpus, "catalog.json"), "utf8"),
).cases;
const c = cat.find((c: any) => c.id === "minimal-baseline");
const zip = readFileSync(resolve(corpus, c.artifacts["bundle.zip"]));
const p = verify(unzip(zip));
const descriptor = "https://archive.example/sci/archive.json";
const transport = {
  get: async (url: string) =>
    url === descriptor
      ? new TextEncoder().encode(
          JSON.stringify({
            schema: "sci-archive/0.1",
            bundle_url: "https://archive.example/{id}.zip",
          }),
        )
      : zip,
};

test("SSRF denies non-public address families and credential URLs", () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "2001:db8::1",
    "2001:0db8::1",
    "2002:7f00:1::",
    "3fff::1",
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.throws(() => externalURL("http://example.com"));
  assert.throws(() => externalURL("https://user:secret@example.com"));
});

test(
  "transactional location registration, retries, admission, expiry, revocation and blocks",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
    const store = new Database(sql);
    const api = handler(store, transport);
    try {
      await sql`truncate sciscape_private.publications,sciscape_private.account_claims,sciscape_private.revocations,sciscape_private.block_events,sciscape_private.reports,sciscape_private.jobs,sciscape_private.verification_locks,sciscape_private.rate_limits cascade`;
      async function submit(ip: string) {
        return api(
          new Request("https://sciscape.io/api/submit/publication", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: p.id, descriptors: [descriptor] }),
          }),
          ip,
        );
      }
      assert.equal((await submit("one")).status, 200);
      let state = await store.state(p.id);
      assert.equal(state.accepted_at, null);
      assert.deepEqual(state.descriptors, [descriptor]);
      assert.equal(
        (await sql`select * from sciscape_catalog_v1.publications`).length,
        0,
      );
      assert.equal((await submit("two")).status, 200);
      assert.equal(
        (await sql`select * from sciscape_private.locations`).length,
        1,
      );
      // Insert evidence through trusted service boundary; cryptographic verification has separate corpus tests.
      await sql`insert into sciscape_private.account_claims(id,public_key,account_type,account_id,record,signature,expires,checked_at,qualifying) values(${hash(new Uint8Array([1]))},${sql.json({ ...p.manifest.public_key })},'domain','example.org',${Buffer.from("verified record")},${Buffer.alloc(64)},now()+interval '1 day',now(),true)`;
      assert.equal((await submit("three")).status, 201);
      state = await store.state(p.id);
      const admitted = state.accepted_at;
      assert.ok(admitted);
      assert.equal(
        (await sql`select * from sciscape_private.jobs where kind='timestamp'`)
          .length,
        1,
      );
      // A browser report is retained and deduplicated; only a server recheck changes source status.
      const report = await store.report(
        p.id,
        "mirror_failure",
        descriptor,
        "fetch_failed",
      );
      assert.equal(
        await store.report(p.id, "mirror_failure", descriptor, "fetch_failed"),
        report,
      );
      assert.deepEqual((await store.state(p.id)).descriptors, [descriptor]);
      await sql`update sciscape_private.jobs set next_attempt=now()+interval '1 day' where kind='timestamp'`;
      assert.deepEqual(await runJob(sql, transport), {
        processed: true,
        state: "complete",
      });
      assert.equal(
        (
          await sql`select state from sciscape_private.jobs where kind='mirror_recheck'`
        )[0].state,
        "complete",
      );
      await store.report(
        p.id,
        "mirror_failure",
        descriptor,
        "fetch_failed_again",
      );
      await sql`delete from sciscape_private.rate_limits where bucket='tsa:shared-egress'`;
      assert.equal(
        (
          await runJob(sql, {
            get: async () => {
              throw new Error("offline");
            },
          })
        ).state,
        "retry_scheduled",
      );
      assert.deepEqual((await store.state(p.id)).descriptors, []);
      assert.equal((await store.state(p.id)).accepted_at, admitted);
      await sql`update sciscape_private.jobs set next_attempt=now() where kind='mirror_recheck'`;
      await sql`delete from sciscape_private.rate_limits where bucket='tsa:shared-egress'`;
      assert.equal((await runJob(sql, transport)).state, "complete");
      assert.deepEqual((await store.state(p.id)).descriptors, [descriptor]);
      await sql`update sciscape_private.account_claims set expires=now()-interval '1 second'`;
      assert.equal((await submit("four")).status, 200);
      assert.equal((await store.state(p.id)).accepted_at, admitted);
      await store.revoke(
        p.manifest.public_key.x,
        new Uint8Array([1]),
        new Uint8Array(64),
      );
      assert.equal(
        (await sql`select revoked from sciscape_catalog_v1.publications`)[0]
          .revoked,
        true,
      );
      await sql`insert into sciscape_private.block_events(target_type,target_value,blocked,reason,operator) values('domain','example.org',true,'test','test')`;
      assert.equal((await store.state(p.id)).blocked, true);
      assert.equal(
        (await sql`select * from sciscape_catalog_v1.publications`).length,
        0,
      );
      assert.equal((await submit("five")).status, 403);
      const response = await api(
        new Request(
          "https://sciscape.io/api/publications/" + p.id + "/sources",
        ),
      );
      assert.deepEqual(await response.json(), { descriptors: [] });
      // Removed/expired association still supports moderation history.
      assert.equal((await store.prefix(p.id.slice(0, 12))).length, 0);
      await sql`insert into sciscape_private.block_events(target_type,target_value,blocked,reason,operator) values('domain','example.org',false,'test','test')`;
      assert.equal((await store.state(p.id)).accepted_at, admitted);
      const token = crypto.randomUUID();
      assert.equal(await store.acquire(p.id, token, "lock-a"), true);
      assert.equal(
        await store.acquire(p.id, crypto.randomUUID(), "lock-b"),
        false,
      );
      await store.release(p.id, token);
    } finally {
      await sql.end();
    }
  },
);

test("operation dispatch awaits lookup failures and sanitizes them", async () => {
  const store = {
    state: async () => {
      throw new Error("private database detail");
    },
  } as unknown as import("../../functions/_shared/store.js").Repository;
  const response = await handler(
    store,
    transport,
  )(new Request("https://sciscape.io/api/publications/" + p.id + "/sources"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: {
      code: "service_unavailable",
      message: "service_unavailable",
      retryable: true,
    },
  });
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

test("archive retrieval uses the shared protocol descriptor checks", async () => {
  const { retrieve } = await import("../../functions/_shared/publications.js");
  const malformed = {
    get: async () =>
      new TextEncoder().encode(
        JSON.stringify({
          schema: "sci-archive/0.1",
          bundle_url: "https://archive.example/{unknown}",
        }),
      ),
  };
  await assert.rejects(retrieve(malformed, descriptor, p.id));
  const verified = await retrieve(transport, descriptor, p.id);
  assert.equal(verified.id, p.id);
});
