import { assertEquals, assertExists } from "@std/assert";
import { createHandler as publicationHandler } from "../../../functions/submit-publication/handler.ts";
import { createHandler as revocationHandler } from "../../../functions/submit-key-revocation/handler.ts";
import { createHandler as timestampHandler } from "../../../functions/submit-timestamp/handler.ts";
import { createHandler as reportHandler } from "../../../functions/submit-report/handler.ts";
import { createHandler as timestampJobsHandler, runTimestampJobs } from "../../../functions/timestamp-jobs/handler.ts";
import { createHandler as recheckHandler } from "../../../functions/source-recheck/handler.ts";
import { sha256 } from "../../../functions/_shared/sci.ts";
import { SKIP_DB } from "../helpers/db.ts";
import { CORPUS_SEED, corpusMinimal, daysFromNow, fixture, signClaim } from "../helpers/fixtures.ts";
import {
  bundleUrl,
  cronRequest,
  freshIp,
  GATEWAY_SECRET,
  type Harness,
  hostDomainClaim,
  jsonRequest,
  multipartRequest,
  publishArchive,
  setup,
} from "../helpers/harness.ts";

const opts = { ignore: SKIP_DB, sanitizeResources: false, sanitizeOps: false };

async function withHarness(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await setup();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

async function json(res: Response) {
  return { status: res.status, body: await res.json() };
}

/** Admit the corpus minimal-baseline publication (qualifying claim on lab.example). */
async function admitMinimal(h: Harness): Promise<{ id: string; descriptor: string }> {
  const bundle = corpusMinimal();
  const descriptor = publishArchive(h.hosts, "archive.test", bundle);
  hostDomainClaim(
    h.hosts,
    "lab.example",
    signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, daysFromNow(30)),
  );
  const r = await json(
    await publicationHandler(() => h.deps)(
      jsonRequest("submit-publication", {
        id: bundle.id,
        descriptors: [descriptor],
        account: { type: "domain", id: "lab.example" },
      }, freshIp()),
    ),
  );
  assertEquals(r.status, 201, JSON.stringify(r.body));
  return { id: bundle.id, descriptor };
}

function revocationParts(extra: [string, Uint8Array][] = []): [string, Uint8Array][] {
  return [
    ["revocation.json", fixture("revocation.json")],
    ["revocation.json.sig", fixture("revocation.json.sig")],
    ...extra,
  ];
}

Deno.test(
  "key revocation: verified, committed, idempotent, with separate timestamp results",
  opts,
  () =>
    withHarness(async (h) => {
      const handler = revocationHandler(() => h.deps);
      const first = await json(await handler(multipartRequest("submit-key-revocation", revocationParts(), freshIp())));
      assertEquals(first.status, 200);
      assertEquals(first.body.x, "B0FOUbkEkRCSvkhN3_l43qNcIhewT-QlZq-BnxuvDPg");
      assertEquals(first.body.status, "revoked");
      const again = await json(
        await handler(
          multipartRequest(
            "submit-key-revocation",
            revocationParts([["revocation.json.sig.tsr", fixture("timestamp/revocation.tsr")]]),
            freshIp(),
          ),
        ),
      );
      assertEquals(again.status, 200);
      assertEquals(again.body.verified_at, first.body.verified_at);
      assertEquals(again.body.timestamps.outcome, "valid");
      assertEquals(again.body.timestamps.retained_count, 1);
      assertEquals(again.body.timestamps.results[0].retention, "retained");
      const [{ n }] = await h.tdb
        .admin`select count(*)::int as n from sciscape_private.timestamp_proofs where source = 'revocation'`;
      assertEquals(n, 1);

      // A bad timestamp never affects the revocation.
      const bad = await json(
        await handler(
          multipartRequest(
            "submit-key-revocation",
            revocationParts([["revocation.json.sig.tsr", fixture("timestamp/wrong-imprint.tsr")]]),
            freshIp(),
          ),
        ),
      );
      assertEquals(bad.status, 200);
      assertEquals(bad.body.timestamps.results[0].result, "invalid");
    }),
);

Deno.test(
  "key revocation: invalid signature 422, duplicate or missing parts 400",
  opts,
  () =>
    withHarness(async (h) => {
      const handler = revocationHandler(() => h.deps);
      const sig = fixture("revocation.json.sig");
      sig[5] ^= 1;
      const bad = await json(
        await handler(
          multipartRequest("submit-key-revocation", [["revocation.json", fixture("revocation.json")], [
            "revocation.json.sig",
            sig,
          ]], freshIp()),
        ),
      );
      assertEquals(bad.status, 422);
      assertEquals(bad.body.error.code, "invalid_revocation");
      const dup = await handler(
        multipartRequest("submit-key-revocation", [...revocationParts(), [
          "revocation.json.sig",
          fixture("revocation.json.sig"),
        ]], freshIp()),
      );
      assertEquals(dup.status, 400);
      const missing = await handler(
        multipartRequest("submit-key-revocation", [["revocation.json", fixture("revocation.json")]], freshIp()),
      );
      assertEquals(missing.status, 400);
      const [{ n }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.revocations`;
      assertEquals(n, 0);
    }),
);

Deno.test(
  "timestamp submission: 404 before admission, retained after, repeat already_retained",
  opts,
  () =>
    withHarness(async (h) => {
      const handler = timestampHandler(() => h.deps);
      const id = corpusMinimal().id;
      const parts = (tsr: Uint8Array): [string, Uint8Array | string][] => [["id", id], ["manifest.json.sig.tsr", tsr]];
      const before = await handler(
        multipartRequest("submit-timestamp", parts(fixture("timestamp/one.tsr")), freshIp()),
      );
      assertEquals(before.status, 404);
      await admitMinimal(h);

      const ok = await json(
        await handler(multipartRequest("submit-timestamp", parts(fixture("timestamp/one.tsr")), freshIp())),
      );
      assertEquals(ok.status, 200, JSON.stringify(ok.body));
      assertEquals(ok.body.id, id);
      assertEquals(ok.body.retained_count, 1);
      assertEquals(ok.body.results[0].result, "verified");
      assertEquals(ok.body.results[0].gen_time, "2026-11-07T12:00:00Z");
      assertEquals(ok.body.results[0].retention, "retained");

      const repeat = await json(
        await handler(multipartRequest("submit-timestamp", parts(fixture("timestamp/one.tsr")), freshIp())),
      );
      assertEquals(repeat.status, 200);
      assertEquals(repeat.body.results[0].retention, "already_retained");
      assertEquals(repeat.body.retained_count, 1);

      const invalid = await json(
        await handler(multipartRequest("submit-timestamp", parts(fixture("timestamp/wrong-imprint.tsr")), freshIp())),
      );
      assertEquals(invalid.status, 422);
      assertEquals(invalid.body.error.code, "invalid_timestamp");

      const untrusted = await json(
        await timestampHandler(() =>
          h.withConfig({
            timestampTrust: { ...h.deps.config.timestampTrust, trustAnchors: [] },
          })
        )(multipartRequest("submit-timestamp", parts(fixture("timestamp/one.tsr")), freshIp())),
      );
      assertEquals(untrusted.status, 403);
      assertEquals(untrusted.body.error.code, "untrusted_timestamp");

      const badId = await handler(
        multipartRequest("submit-timestamp", [["id", id.toUpperCase()], [
          "manifest.json.sig.tsr",
          fixture("timestamp/one.tsr"),
        ]], freshIp()),
      );
      assertEquals(badId.status, 400);
    }),
);

Deno.test(
  "reports: mirror failure schedules a recheck, content creates a case, combining and limits",
  opts,
  () =>
    withHarness(async (h) => {
      const { id, descriptor } = await admitMinimal(h);
      const handler = reportHandler(() => h.deps);
      const mirror = await json(
        await handler(
          jsonRequest("submit-report", { id, kind: "mirror_failure", descriptor, reason: "fetch_failed" }, freshIp()),
        ),
      );
      assertEquals(mirror.status, 202);
      assertExists(mirror.body.report_id);
      const [job] = await h.tdb.admin`select kind, input from sciscape_private.jobs where kind = 'source_recheck'`;
      assertEquals(job.input.descriptor, descriptor);
      const [loc] = await h.tdb.admin`select status, browser_report_reason from sciscape_private.locations`;
      assertEquals([loc.status, loc.browser_report_reason], ["ok", "fetch_failed"]);

      const again = await json(
        await handler(
          jsonRequest("submit-report", { id, kind: "mirror_failure", descriptor, reason: "fetch_failed" }, freshIp()),
        ),
      );
      assertEquals(again.body.report_id, mirror.body.report_id, "identical open reports combine");

      const unknown = await handler(
        jsonRequest("submit-report", {
          id,
          kind: "mirror_failure",
          descriptor: "https://other.test/a.json",
          reason: "fetch_failed",
        }, freshIp()),
      );
      assertEquals(unknown.status, 404);
      const content = await json(
        await handler(
          jsonRequest("submit-report", { id, kind: "content", reason: "Misattributed authorship." }, freshIp()),
        ),
      );
      assertEquals(content.status, 202);
      const unregistered = await handler(
        jsonRequest("submit-report", { id: "f".repeat(64), kind: "content", reason: "x" }, freshIp()),
      );
      assertEquals(unregistered.status, 404);

      const ip = "192.0.2.77";
      assertEquals(
        (await handler(jsonRequest("submit-report", { id, kind: "content", reason: "one" }, ip))).status,
        202,
      );
      const limited = await handler(jsonRequest("submit-report", { id, kind: "content", reason: "two" }, ip));
      assertEquals(limited.status, 429);
      assertExists(limited.headers.get("retry-after"));
      assertEquals(
        (await handler(
          jsonRequest("submit-report", { id, kind: "content", reason: "x", url: "https://evil.test" }, freshIp()),
        )).status,
        400,
      );
    }),
);

Deno.test(
  "timestamp job: fake TSA token verified and retained; transient failure retried",
  opts,
  () =>
    withHarness(async (h) => {
      const { id } = await admitMinimal(h);
      const signature = corpusMinimal().signature;
      const requests: Uint8Array[] = [];
      let fail = true;
      h.hosts.set("https://tsa.test/tsr", async (req) => {
        requests.push(new Uint8Array(await req.arrayBuffer()));
        if (req.headers.get("content-type") !== "application/timestamp-query") {
          return new Response(null, { status: 400 });
        }
        if (fail) return new Response("busy", { status: 503 });
        return new Response(fixture("timestamp/one.tsr"), {
          headers: { "content-type": "application/timestamp-reply" },
        });
      });

      const first = await runTimestampJobs(h.deps, { budgetMs: 5000 });
      assertEquals(first.failed, 1);
      const [pending] = await h.tdb
        .admin`select state, attempts, last_error from sciscape_private.jobs where kind = 'timestamp'`;
      assertEquals([pending.state, pending.attempts], ["pending", 1]);
      assertEquals(pending.last_error, "TSA HTTP 503");
      // The request is an RFC 3161 TimeStampReq over SHA-256 of the signature.
      assertEquals(requests[0].slice(-35, -3), sha256(signature));

      fail = false;
      await h.tdb.admin`update sciscape_private.jobs set next_attempt_at = now()`;
      await h.tdb.admin`delete from sciscape_private.rate_limits`;
      const res = await timestampJobsHandler(() => h.deps, { budgetMs: 5000 })(cronRequest("timestamp-jobs"));
      assertEquals(res.status, 200);
      const counts = await res.json();
      assertEquals(counts.succeeded, 1, JSON.stringify(counts));
      const [job] = await h.tdb.admin`select state, result from sciscape_private.jobs where kind = 'timestamp'`;
      assertEquals(job.state, "succeeded");
      const [proof] = await h.tdb.admin`select source, gen_time from sciscape_private.timestamp_proofs`;
      assertEquals(proof.source, "job");
      const [{ file }] = await h.tdb.admin`select sciscape_private.timestamp_file(${id}) as file`;
      assertEquals(new Uint8Array(file), fixture("timestamp/one.tsr"));

      // The scheduled worker accepts only the cron secret.
      assertEquals(
        (await timestampJobsHandler(() => h.deps)(cronRequest("timestamp-jobs", GATEWAY_SECRET))).status,
        401,
      );
    }),
);

Deno.test(
  "timestamp job: global TSA pacing releases the job without counting an attempt",
  opts,
  () =>
    withHarness(async (h) => {
      await admitMinimal(h);
      h.hosts.set("https://tsa.test/tsr", () => new Response(fixture("timestamp/one.tsr")));
      // Another worker just used the shared bucket for a long interval.
      await h.tdb
        .admin`insert into sciscape_private.rate_limits (bucket, tat) values ('tsa:tsr.open-tsa.eu', now() + interval '30 seconds')`;
      const counts = await runTimestampJobs(h.deps, { budgetMs: 5000, sleep: () => Promise.resolve() });
      assertEquals(counts.released, 1);
      const [job] = await h.tdb.admin`select state, attempts from sciscape_private.jobs where kind = 'timestamp'`;
      assertEquals([job.state, job.attempts], ["pending", 0]);
      assertEquals(h.hosts.hitCount("https://tsa.test/tsr"), 0);
    }),
);

Deno.test(
  "source recheck: a vanished bundle is recorded as missing; a restored one as ok",
  opts,
  () =>
    withHarness(async (h) => {
      const { id, descriptor } = await admitMinimal(h);
      h.hosts.delete(bundleUrl("archive.test", corpusMinimal()));
      await reportHandler(() => h.deps)(
        jsonRequest("submit-report", { id, kind: "mirror_failure", descriptor, reason: "not_found" }, freshIp()),
      );
      const handler = recheckHandler(() => h.deps, { budgetMs: 10_000 });
      let res = await handler(cronRequest("source-recheck"));
      assertEquals(res.status, 200);
      assertEquals((await res.json()).missing, 1);
      let [loc] = await h.tdb.admin`select status from sciscape_private.locations`;
      assertEquals(loc.status, "missing");

      h.hosts.set(bundleUrl("archive.test", corpusMinimal()), corpusMinimal().zip);
      await h.tdb
        .admin`select sciscape_private.enqueue_job('source_recheck', 'source_recheck:' || ${id} || ':' || ${descriptor}, jsonb_build_object('publication_id', ${id}::text, 'descriptor', ${descriptor}::text), true)`;
      res = await handler(cronRequest("source-recheck"));
      assertEquals((await res.json()).ok, 1);
      [loc] = await h.tdb.admin`select status from sciscape_private.locations`;
      assertEquals(loc.status, "ok");
    }),
);
