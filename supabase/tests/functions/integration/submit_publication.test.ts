import { assert, assertEquals, assertExists, assertMatch } from "@std/assert";
import { createHandler } from "../../../functions/submit-publication/handler.ts";
import { createHandler as revocationHandler } from "../../../functions/submit-key-revocation/handler.ts";
import { createHandler as recheckHandler } from "../../../functions/source-recheck/handler.ts";
import { checkClaim } from "../../../functions/_shared/retrieval.ts";
import { sqlArg } from "../../../functions/_shared/db.ts";
import { buildCanonicalZip, sha256 } from "../../../functions/_shared/sci.ts";
import { SKIP_DB } from "../helpers/db.ts";
import {
  buildBundle,
  CORPUS_SEED,
  corpusMinimal,
  daysFromNow,
  fixture,
  seedFrom,
  signClaim,
  type TestBundle,
} from "../helpers/fixtures.ts";
import {
  bundleUrl,
  cronRequest,
  freshIp,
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

async function submit(h: Harness, body: unknown, ip = freshIp(), headers: Record<string, string> = {}) {
  const res = await createHandler(() => h.deps)(jsonRequest("submit-publication", body, ip, headers));
  return { status: res.status, headers: res.headers, body: await res.json() };
}

/** Publish `bundle` on archive.test with a qualifying claim hosted on lab.example. */
function qualifying(h: Harness, bundle: TestBundle, seed = CORPUS_SEED, expires = daysFromNow(30)) {
  const descriptor = publishArchive(h.hosts, "archive.test", bundle);
  hostDomainClaim(h.hosts, "lab.example", signClaim(seed, { type: "domain", id: "lab.example" }, expires));
  return { id: bundle.id, descriptors: [descriptor], account: { type: "domain", id: "lab.example" } };
}

function lapsedClaim(h: Harness, expires: Date) {
  const bundle = corpusMinimal();
  const descriptor = publishArchive(h.hosts, "archive.test", bundle, { entry: true });
  h.hosts.set(`https://archive.test/files/${bundle.id}/manifest.json.sig.tsr`, fixture("timestamp/one.tsr"));
  hostDomainClaim(h.hosts, "lab.example", signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, expires));
  return { id: bundle.id, descriptors: [descriptor], account: { type: "domain", id: "lab.example" } };
}

Deno.test(
  "an expired claim admits a publication timestamped before expiry and retains the proof",
  opts,
  () =>
    withHarness(async (h) => {
      const r = await submit(h, lapsedClaim(h, new Date("2026-11-07T13:00:00Z")));
      assertEquals(r.status, 201, JSON.stringify(r.body));
      assertEquals(r.body.status, "accepted");
      const count = await h.deps.db.call<number>("timestamp_proof_count", [
        sqlArg.bytea(sha256(corpusMinimal().signature)),
      ]);
      assertEquals(count, 1);
    }),
);

Deno.test(
  "an expired claim does not admit a publication timestamped after expiry",
  opts,
  () =>
    withHarness(async (h) => {
      const r = await submit(h, lapsedClaim(h, new Date("2026-11-07T11:00:00Z")));
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.reason, "no_qualifying_association");
    }),
);

for (const route of ["entry", "bundle", "fallback"]) {
  Deno.test(`current claim imports ${route} archive timestamp during admission`, opts, () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const descriptor = publishArchive(h.hosts, "archive.test", bundle, { entry: route !== "bundle" });
      const entry = `https://archive.test/files/${bundle.id}/manifest.json.sig.tsr`;
      const sidecar = `https://archive.test/bundles/${bundle.id}.tsr`;
      if (route === "fallback") h.hosts.set(entry, "invalid timestamp");
      h.hosts.set(route === "entry" ? entry : sidecar, fixture("timestamp/one.tsr"));
      hostDomainClaim(
        h.hosts,
        "lab.example",
        signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, daysFromNow(30)),
      );
      const r = await submit(h, {
        id: bundle.id,
        descriptors: [descriptor],
        account: { type: "domain", id: "lab.example" },
      });
      assertEquals(r.status, 201, JSON.stringify(r.body));
      assertEquals(r.body.status, "accepted");
      const retained = await h.deps.db.call<Uint8Array>("timestamp_file", [sqlArg.text(bundle.id)]);
      assertEquals([...retained], [...fixture("timestamp/one.tsr")]);
    }));
}

Deno.test(
  "resubmission discovers a later timestamp with a reused current claim and remains idempotent",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const request = qualifying(h, bundle);
      const first = await submit(h, request);
      assertEquals(first.status, 201);
      h.hosts.set(`https://archive.test/bundles/${bundle.id}.tsr`, fixture("timestamp/one.tsr"));
      for (let i = 0; i < 2; i++) {
        const r = await submit(h, request);
        assertEquals(r.status, 200);
        assertEquals(r.body.accepted_at, first.body.accepted_at);
        assertEquals(
          await h.deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sha256(bundle.signature))]),
          1,
        );
      }
    }),
);

Deno.test(
  "invalid optional timestamps do not prevent admission or suppress the timestamp job",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const request = qualifying(h, bundle);
      h.hosts.set(`https://archive.test/bundles/${bundle.id}.tsr`, "not a timestamp");
      const r = await submit(h, request);
      assertEquals(r.status, 201);
      assertEquals(await h.deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sha256(bundle.signature))]), 0);
      const [{ n }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.jobs where kind = 'timestamp'`;
      assertEquals(n, 1);
    }),
);

const LAPSED = new Date("2026-11-07T13:00:00Z");

function removeHostedClaim(h: Harness, expires = LAPSED): void {
  const { x } = signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, expires);
  h.hosts.delete(`https://lab.example/.well-known/sci/keys/${x}.json`);
  h.hosts.delete(`https://lab.example/.well-known/sci/keys/${x}.json.sig`);
}

async function recheckClaims(h: Harness) {
  await h.tdb.admin`update sciscape_private.account_claims set checked_at = now() - interval '8 days'
    where account_id = 'lab.example'`;
  await h.tdb.admin`select sciscape_private.schedule_source_rechecks('7 days')`;
  const res = await recheckHandler(() => h.deps)(cronRequest("source-recheck"));
  assertEquals(res.status, 200);
  return await res.json();
}

async function claimInvalidated(h: Harness): Promise<boolean> {
  const [row] = await h.tdb.admin`select bool_or(invalidated_at is not null) as v
    from sciscape_private.account_claims where account_id = 'lab.example'`;
  return row.v === true;
}

Deno.test(
  "removing a lapsed claim ends it when the account is resubmitted",
  opts,
  () =>
    withHarness(async (h) => {
      const request = lapsedClaim(h, LAPSED);
      assertEquals((await submit(h, request)).status, 201);
      removeHostedClaim(h);
      await submit(h, request);
      assertEquals(await claimInvalidated(h), true);
    }),
);

Deno.test(
  "a later publication without a qualifying proof does not end a lapsed claim",
  opts,
  () =>
    withHarness(async (h) => {
      assertEquals((await submit(h, lapsedClaim(h, LAPSED))).status, 201);
      const later = await buildBundle({ seed: CORPUS_SEED, title: "After the claim lapsed" });
      const r = await submit(h, {
        id: later.id,
        descriptors: [publishArchive(h.hosts, "later.test", later)],
        account: { type: "domain", id: "lab.example" },
      });
      assertEquals(r.body.reason, "no_qualifying_association");
      assertEquals(await claimInvalidated(h), false);
    }),
);

Deno.test(
  "the scheduled recheck keeps a hosted lapsed claim and ends a removed one",
  opts,
  () =>
    withHarness(async (h) => {
      assertEquals((await submit(h, lapsedClaim(h, LAPSED))).status, 201);
      assertEquals((await recheckClaims(h)).claim_ok, 1);
      assertEquals(await claimInvalidated(h), false);
      removeHostedClaim(h);
      assertEquals((await recheckClaims(h)).claim_gone, 1);
      assertEquals(await claimInvalidated(h), true);
    }),
);

for (const status of [429, 408]) {
  Deno.test(
    `a ${status} on the claim signature does not end a lapsed claim`,
    opts,
    () =>
      withHarness(async (h) => {
        assertEquals((await submit(h, lapsedClaim(h, LAPSED))).status, 201);
        const { x } = signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, LAPSED);
        h.hosts.set(`https://lab.example/.well-known/sci/keys/${x}.json.sig`, () => new Response("", { status }));
        assertEquals((await recheckClaims(h)).claim_ok, 1);
        assertEquals(await claimInvalidated(h), false);
      }),
  );
}

Deno.test(
  "accepted with a qualifying domain claim; repeat is idempotent and reuses checks",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const request = qualifying(h, bundle);
      const first = await submit(h, request);
      assertEquals(first.status, 201, JSON.stringify(first.body));
      assertEquals(first.body.status, "accepted");
      assertEquals(first.body.id, bundle.id);
      assertEquals(first.body.publication_url, `https://sciscape.test/p/${bundle.id}`);
      assertMatch(first.body.accepted_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assertEquals(Object.keys(first.body).sort(), ["accepted_at", "id", "publication_url", "status"]);

      const [pub] = await h.tdb
        .admin`select accepted_at, policy_version, sci_json is not null as has_sci from sciscape_private.publications`;
      assert(pub.has_sci);
      assertEquals(pub.policy_version, "2026-12-10");
      const [{ n: jobs }] = await h.tdb
        .admin`select count(*)::int as n from sciscape_private.jobs where kind = 'timestamp'`;
      assertEquals(jobs, 1);
      const [{ n: evidence }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.admission_claims`;
      assertEquals(evidence, 1);

      const [before] = await h.tdb.admin`select verified_at from sciscape_private.locations`;
      const again = await submit(h, request);
      assertEquals(again.status, 200);
      assertEquals(again.body.status, "accepted");
      assertEquals(again.body.accepted_at, first.body.accepted_at);
      const [after] = await h.tdb.admin`select verified_at from sciscape_private.locations`;
      assertEquals(after.verified_at, before.verified_at, "successful check reused");
      const [{ n: locs }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.locations`;
      assertEquals(locs, 1);
    }),
);

Deno.test(
  "locations_recorded without an account hint and with a non-qualifying subdomain",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = await buildBundle({ title: "No association" });
      const descriptor = publishArchive(h.hosts, "archive.test", bundle);
      const r = await submit(h, { id: bundle.id, descriptors: [descriptor] });
      assertEquals(r.status, 200);
      assertEquals(r.body.status, "locations_recorded");
      assertEquals(r.body.reason, "no_qualifying_association");
      assertEquals(r.body.accepted_at, null);
      assertExists(r.body.message);

      hostDomainClaim(
        h.hosts,
        "sub.example.org",
        signClaim(CORPUS_SEED, { type: "domain", id: "sub.example.org" }, daysFromNow(30)),
      );
      const sub = await submit(h, {
        id: bundle.id,
        descriptors: [descriptor],
        account: { type: "domain", id: "sub.example.org" },
      });
      assertEquals(sub.body.reason, "no_qualifying_association");
      const [{ n }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.account_claims`;
      assertEquals(n, 1, "the verified association is retained even though it does not qualify");

      // An unverifiable hint (claim not hosted) does not prevent registration.
      const missing = await submit(h, {
        id: bundle.id,
        descriptors: [descriptor],
        account: { type: "domain", id: "nothing.example" },
      });
      assertEquals(missing.status, 200);
    }),
);

Deno.test(
  "a verified SCI Sites claim requires a verified descriptor on the same host",
  opts,
  () =>
    withHarness(async (h) => {
      const host = "sci.researcher.chatgpt.site";
      const bundle = corpusMinimal();
      const siteDescriptor = publishArchive(h.hosts, host, bundle);
      const mirror = publishArchive(h.hosts, "mirror.example", bundle);
      const account = { type: "domain", id: host };
      const missingClaim = await submit(h, { id: bundle.id, descriptors: [siteDescriptor], account });
      assertEquals(missingClaim.body.status, "locations_recorded");

      hostDomainClaim(h.hosts, host, signClaim(CORPUS_SEED, account, daysFromNow(30)));
      const wrongHost = await submit(h, { id: bundle.id, descriptors: [mirror], account });
      assertEquals(wrongHost.body.status, "locations_recorded");
      assertEquals(wrongHost.body.reason, "no_qualifying_association");

      const accepted = await submit(h, { id: bundle.id, descriptors: [siteDescriptor], account });
      assertEquals(accepted.status, 201, JSON.stringify(accepted.body));
      assertEquals(accepted.body.status, "accepted");

      const other = await buildBundle({ title: "Another publication with the same signer" });
      const otherMirror = publishArchive(h.hosts, "mirror.example", other);
      const unrelated = await submit(h, { id: other.id, descriptors: [otherMirror] });
      assertEquals(unrelated.body.reason, "no_qualifying_association");

      const fresh = await buildBundle({ title: "Fresh Site and claim", seed: seedFrom("fresh-site") });
      const freshHost = "sci.fresh-researcher.chatgpt.site";
      const freshAccount = { type: "domain", id: freshHost };
      hostDomainClaim(h.hosts, freshHost, signClaim(seedFrom("fresh-site"), freshAccount, daysFromNow(30)));
      const freshDescriptor = publishArchive(h.hosts, freshHost, fresh);
      const freshAdmission = await submit(h, { id: fresh.id, descriptors: [freshDescriptor], account: freshAccount });
      assertEquals(freshAdmission.status, 201, JSON.stringify(freshAdmission.body));
    }),
);

Deno.test(
  "Site admission checks the descriptor origin even when the location was already verified",
  opts,
  () =>
    withHarness(async (h) => {
      const host = "sci.researcher.chatgpt.site";
      const bundle = corpusMinimal();
      const site = publishArchive(h.hosts, host, bundle);
      const mirror = publishArchive(h.hosts, "mirror.example", bundle);
      assertEquals((await submit(h, { id: bundle.id, descriptors: [site] })).body.status, "locations_recorded");

      const account = { type: "domain", id: host };
      hostDomainClaim(h.hosts, host, signClaim(CORPUS_SEED, account, daysFromNow(30)));
      const otherPort = publishArchive(h.hosts, host + ":8443", bundle);
      h.hosts.set(site, { status: 302, headers: { location: mirror } });
      const redirected = await submit(h, { id: bundle.id, descriptors: [mirror, site], account });
      assertEquals(redirected.body.reason, "no_qualifying_association");
      const differentOrigin = await submit(h, { id: bundle.id, descriptors: [mirror, otherPort], account });
      assertEquals(differentOrigin.body.reason, "no_qualifying_association");
    }),
);

Deno.test(
  "Site admission fetches both claim files directly, including for a cached claim",
  opts,
  () =>
    withHarness(async (h) => {
      const host = "sci.researcher.chatgpt.site";
      const bundle = corpusMinimal();
      const site = publishArchive(h.hosts, host, bundle);
      const mirror = publishArchive(h.hosts, "mirror.example", bundle);
      const account = { type: "domain", id: host };
      const claim = signClaim(CORPUS_SEED, account, daysFromNow(30));
      hostDomainClaim(h.hosts, host, claim);
      hostDomainClaim(h.hosts, "www." + host, claim);
      const cached = await submit(h, { id: bundle.id, descriptors: [mirror], account });
      assertEquals(cached.body.reason, "no_qualifying_association");

      for (const extension of [".json", ".json.sig"]) {
        hostDomainClaim(h.hosts, host, claim);
        const path = "/.well-known/sci/keys/" + claim.x + extension;
        const destination = "https://www." + host + path;
        h.hosts.set("https://" + host + path, { status: 308, headers: { location: destination } });
        const redirected = await submit(h, { id: bundle.id, descriptors: [site], account });
        assertEquals(redirected.body.reason, "no_qualifying_association");
        assertEquals(h.hosts.hitCount(destination), 0);
      }
    }),
);

Deno.test("claim retrieval rejects redirects to subdomains other than www", opts, () =>
  withHarness(async (h) => {
    const bundle = await buildBundle({ title: "Redirected claim" });
    const descriptor = publishArchive(h.hosts, "archive.test", bundle);
    const c = signClaim(CORPUS_SEED, { type: "domain", id: "redirect.example" }, daysFromNow(30));
    hostDomainClaim(h.hosts, "claims.redirect.example", c);
    for (const suffix of [".json", ".json.sig"]) {
      h.hosts.set(`https://redirect.example/.well-known/sci/keys/${c.x}${suffix}`, {
        status: 301,
        headers: { location: `https://claims.redirect.example/.well-known/sci/keys/${c.x}${suffix}` },
      });
    }
    const r = await submit(h, {
      id: bundle.id,
      descriptors: [descriptor],
      account: { type: "domain", id: "redirect.example" },
    });
    assertEquals(r.body.reason, "no_qualifying_association");
  }));

Deno.test("revoked key registers locations only", opts, () =>
  withHarness(async (h) => {
    const rev = await revocationHandler(() => h.deps)(multipartRequest("submit-key-revocation", [
      ["revocation.json", fixture("revocation.json")],
      ["revocation.json.sig", fixture("revocation.json.sig")],
    ], freshIp()));
    assertEquals(rev.status, 200);
    const r = await submit(h, qualifying(h, corpusMinimal()));
    assertEquals(r.status, 200);
    assertEquals(r.body.status, "locations_recorded");
    assertEquals(r.body.reason, "revoked_key");
  }));

Deno.test("non-baseline publication: 403 not_baseline, nothing recorded", opts, () =>
  withHarness(async (h) => {
    const bundle = await buildBundle({ withLicense: false });
    const r = await submit(h, qualifying(h, bundle));
    assertEquals(r.status, 403);
    assertEquals(r.body.error.code, "not_baseline");
    const [{ n }] = await h.tdb.admin`select count(*)::int as n from sciscape_private.publications`;
    assertEquals(n, 0);
  }));

Deno.test("JPEG display file: 403 not_baseline with display_files unmet", opts, () =>
  withHarness(async (h) => {
    const bundle = await buildBundle({ display: { "files/fig.jpg": new Uint8Array([0xff, 0xd8, 0xff]) } });
    const r = await submit(h, qualifying(h, bundle));
    assertEquals(r.status, 403);
    assertEquals(r.body.error.code, "not_baseline");
    assertEquals(r.body.error.message.includes("display_files"), true);
  }));

Deno.test(
  "verification failures: invalid 422, unsupported_schema 422, wrong bytes 422",
  opts,
  () =>
    withHarness(async (h) => {
      const invalid = await buildBundle({ manifestExtra: { extra: true } });
      let r = await submit(h, qualifying(h, invalid));
      assertEquals(r.status, 422);
      assertEquals(r.body.error.code, "invalid_publication");

      const unsupported = await buildBundle({ schema: "sci-publication/9.9" });
      r = await submit(h, qualifying(h, unsupported));
      assertEquals(r.status, 422);
      assertEquals(r.body.error.code, "unsupported_schema");

      // A source serving a ZIP whose sci.json bytes differ from the manifest.
      const good = await buildBundle({ title: "Tampered" });
      const descriptor = publishArchive(h.hosts, "tamper.test", good);
      const zip = good.zip.slice();
      const at = new TextDecoder("latin1").decode(zip).indexOf("Synthetic bundle");
      zip[at] = "X".charCodeAt(0);
      h.hosts.set(bundleUrl("tamper.test", good), zip);
      r = await submit(h, { id: good.id, descriptors: [descriptor] });
      assertEquals(r.status, 422);
      assertEquals(r.body.error.code, "no_verified_location");

      // Bad signature from the only source: no verified location.
      const badSig = await buildBundle({ title: "Bad signature" });
      const sig = badSig.signature.slice();
      sig[0] ^= 1;
      const forged = { ...badSig, signature: sig, zip: buildCanonicalZip(badSig.manifest, sig, badSig.files) };
      r = await submit(h, { id: badSig.id, descriptors: [publishArchive(h.hosts, "badsig.test", forged)] });
      assertEquals(r.status, 422);
    }),
);

Deno.test("busy verification lock: 429 with Retry-After", opts, () =>
  withHarness(async (h) => {
    const request = qualifying(h, corpusMinimal());
    await h.deps.db.call("acquire_verification_lock", [sqlArg.text(request.id), sqlArg.integer(60)]);
    const r = await submit(h, request);
    assertEquals(r.status, 429);
    assertEquals(r.body.error.code, "verification_busy");
    assertEquals(r.body.error.retryable, true);
    assertEquals(r.headers.get("retry-after"), "5");
  }));

Deno.test("default submission uses a fixed lease and one archive reuse lookup", opts, () =>
  withHarness(async (h) => {
    const request = qualifying(h, corpusMinimal());
    const calls: string[] = [];
    let firstFetch = true;
    const deps = {
      ...h.deps,
      db: {
        ...h.deps.db,
        call: <T>(name: string, args?: Parameters<typeof h.deps.db.call>[1]) => {
          calls.push(name);
          return h.deps.db.call<T>(name, args);
        },
      },
      fetch: async (url: string, init?: RequestInit) => {
        if (firstFetch) {
          firstFetch = false;
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
        return h.deps.fetch(url, init);
      },
    };
    const result = await submit({ ...h, deps }, request);
    assertEquals(result.status, 201, JSON.stringify(result.body));
    assertEquals(calls.filter((name) => name === "renew_verification_lock"), []);
    assertEquals(calls.filter((name) => name === "reusable_locations"), ["reusable_locations"]);
    assertEquals(calls.filter((name) => name === "release_verification_lock"), ["release_verification_lock"]);
  }));

for (const lose of [false, true]) {
  Deno.test(
    `slow submission ${lose ? "aborts after lease loss" : "renews its lease"}`,
    opts,
    () =>
      withHarness(async (h) => {
        await h.tdb
          .admin`update sciscape_private.settings set value = jsonb_set(value, '{verification_lease_seconds}', '1') where key = 'submissions'`;
        const request = qualifying(h, corpusMinimal());
        let first = true;
        let aborted = false;
        const deps = {
          ...h.deps,
          fetch: async (url: string, init?: RequestInit) => {
            if (first) {
              first = false;
              if (lose) {
                await h.tdb
                  .admin`update sciscape_private.verification_locks set expires_at = clock_timestamp() - interval '1 second' where publication_id = ${request.id}`;
              }
              await new Promise((resolve) => setTimeout(resolve, 1300));
              aborted = init?.signal?.aborted ?? false;
              init?.signal?.throwIfAborted();
            }
            return h.deps.fetch(url, init);
          },
        };
        const r = await submit({ ...h, deps }, request);
        assertEquals(r.status, lose ? 409 : 201, JSON.stringify(r.body));
        assertEquals(aborted, lose);
        if (lose) {
          assertEquals(r.body.error.code, "verification_lock_lost");
          assertEquals(r.body.error.retryable, true);
          assertEquals(r.headers.get("retry-after"), "1");
          const rows = await h.tdb
            .admin`select count(*)::int as n from sciscape_private.publications`;
          assertEquals(rows[0].n, 0);
        }
        const locks = await h.tdb
          .admin`select count(*)::int as n from sciscape_private.verification_locks`;
        assertEquals(
          locks[0].n,
          0,
          "lease released on both success and failure",
        );
      }),
  );
}

Deno.test(
  "committed submission keeps success even if a renewal fails before its response",
  opts,
  () =>
    withHarness(async (h) => {
      await h.tdb
        .admin`update sciscape_private.settings set value = jsonb_set(value, '{verification_lease_seconds}', '1') where key = 'submissions'`;
      const request = qualifying(h, corpusMinimal());
      let committed = false;
      const db = {
        ...h.deps.db,
        call: async <T>(name: string, args?: Parameters<typeof h.deps.db.call>[1]): Promise<T> => {
          if (name === "renew_verification_lock" && committed) return false as T;
          const result = await h.deps.db.call<T>(name, args);
          if (name === "record_submission") {
            committed = true;
            await new Promise((r) => setTimeout(r, 1300));
          }
          return result;
        },
      };
      const r = await submit({ ...h, deps: { ...h.deps, db } }, request);
      assert(committed);
      assertEquals(r.status, 201, JSON.stringify(r.body));
    }),
);

Deno.test("lost lease never downgrades a registered location", opts, () =>
  withHarness(async (h) => {
    const request = qualifying(h, corpusMinimal());
    assertEquals((await submit(h, request)).status, 201);
    const before = await h.tdb
      .admin`select status, last_checked_at from sciscape_private.locations where publication_id = ${request.id}`;
    await h.tdb
      .admin`update sciscape_private.settings set value = jsonb_set(value, '{verification_lease_seconds}', '1') where key = 'submissions'`;
    const deps = {
      ...h.deps,
      fetch: async (_url: string, init?: RequestInit): Promise<Response> => {
        await h.tdb
          .admin`update sciscape_private.verification_locks set expires_at = clock_timestamp() - interval '1 second' where publication_id = ${request.id}`;
        await new Promise((r) => setTimeout(r, 1200));
        init?.signal?.throwIfAborted();
        throw new Error("expected lease abort");
      },
    };
    const r = await submit({ ...h, deps }, request);
    assertEquals(r.status, 409, JSON.stringify(r.body));
    const after = await h.tdb
      .admin`select status, last_checked_at from sciscape_private.locations where publication_id = ${request.id}`;
    assertEquals(after, before);
  }));

Deno.test(
  "new handler keeps the legacy path against pre-migration database responses",
  opts,
  () =>
    withHarness(async (h) => {
      await h.tdb
        .admin`update sciscape_private.settings set value = value - 'verification_lease_seconds' where key = 'submissions'`;
      const request = qualifying(h, corpusMinimal());
      const db = {
        ...h.deps.db,
        call: async <T>(name: string, args?: Parameters<typeof h.deps.db.call>[1]): Promise<T> => {
          assert(name !== "renew_verification_lock");
          const result = await h.deps.db.call<T>(name, args);
          if (name === "acquire_verification_lock") {
            assertEquals(args?.[1]?.value, null);
            delete (result as { ttl_seconds?: number }).ttl_seconds;
          }
          return result;
        },
      };
      const r = await submit({ ...h, deps: { ...h.deps, db } }, request);
      assertEquals(r.status, 201, JSON.stringify(r.body));
    }),
);

Deno.test("per-IP rate limit before verification: 429", opts, () =>
  withHarness(async (h) => {
    const request = qualifying(h, corpusMinimal());
    const ip = "192.0.2.200";
    const first = await submit(h, request, ip);
    assertEquals(first.status, 201);
    const hits = h.hosts.requests.length;
    const second = await submit(h, request, ip);
    assertEquals(second.status, 429);
    assertEquals(second.body.error.code, "rate_limited");
    assertExists(second.headers.get("retry-after"));
    assertEquals(h.hosts.requests.length, hits, "no network verification after the limit");
  }));

Deno.test(
  "second archive registers alongside a reused one; entry_url archives work",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = await buildBundle({ title: "Two archives" });
      const a = publishArchive(h.hosts, "a.archive.test", bundle);
      let r = await submit(h, { id: bundle.id, descriptors: [a] });
      assertEquals(r.status, 200);
      const b = publishArchive(h.hosts, "b.archive.test", bundle, { entry: true });
      const [before] = await h.tdb.admin`select verified_at from sciscape_private.locations where descriptor = ${a}`;
      r = await submit(h, { id: bundle.id, descriptors: [a, b] });
      assertEquals(r.status, 200);
      const rows = await h.tdb
        .admin`select descriptor, status, verified_at from sciscape_private.locations order by descriptor`;
      assertEquals(rows.map((x) => x.descriptor), [a, b]);
      assertEquals(rows[0].verified_at, before.verified_at, "archive A reused");
    }),
);

Deno.test(
  "source failures: 503 when unreachable, 422 when missing; registered failures recorded",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = await buildBundle({ title: "Flaky" });
      const down = "https://down.test/.well-known/sci/archive.json";
      h.hosts.set(down, { status: 503 });
      let r = await submit(h, { id: bundle.id, descriptors: [down] });
      assertEquals(r.status, 503);
      assertEquals(r.body.error.code, "source_unavailable");
      assertEquals(r.body.error.retryable, true);

      r = await submit(h, { id: bundle.id, descriptors: ["https://gone.test/.well-known/sci/archive.json"] });
      assertEquals(r.status, 422);
      assertEquals(r.body.error.code, "no_verified_location");

      // A registered location that later disappears, submitted with a working one.
      const a = publishArchive(h.hosts, "a.test", bundle);
      const b = publishArchive(h.hosts, "b.test", bundle);
      assertEquals((await submit(h, { id: bundle.id, descriptors: [b] })).status, 200);
      await h.tdb.admin`update sciscape_private.locations set status = 'unreachable'`; // known failure: no reuse
      h.hosts.delete(bundleUrl("b.test", bundle));
      r = await submit(h, { id: bundle.id, descriptors: [a, b] });
      assertEquals(r.status, 200);
      const rows = await h.tdb.admin`select descriptor, status from sciscape_private.locations order by descriptor`;
      assertEquals(rows.map((x) => [x.descriptor, x.status]), [[a, "ok"], [b, "missing"]]);
    }),
);

Deno.test("private and blocked destinations never registered", opts, () =>
  withHarness(async (h) => {
    const bundle = await buildBundle({ title: "SSRF" });
    let r = await submit(h, { id: bundle.id, descriptors: ["https://127.0.0.1/.well-known/sci/archive.json"] });
    assertEquals(r.status, 422);
    r = await submit(h, { id: bundle.id, descriptors: ["http://archive.test/a.json"] });
    assertEquals(r.status, 400);
    const descriptor = publishArchive(h.hosts, "blocked.test", bundle);
    await h.tdb.admin`select sciscape_private.block('source_host', 'blocked.test', 'test', 'tester')`;
    r = await submit(h, { id: bundle.id, descriptors: [descriptor] });
    assertEquals(r.status, 403);
    assertEquals(r.body.error.reason, "source_blocked");
  }));

Deno.test("key block refuses after the manifest is read", opts, () =>
  withHarness(async (h) => {
    const bundle = await buildBundle({ seed: seedFrom("blocked") });
    await h.tdb.admin`select sciscape_private.block('key', ${bundle.x}, 'test', 'tester')`;
    const r = await submit(h, { id: bundle.id, descriptors: [publishArchive(h.hosts, "archive.test", bundle)] });
    assertEquals(r.status, 403);
    assertEquals(r.body.error.code, "policy_refused");
    assertEquals(r.body.error.reason, "key_blocked");
  }));

Deno.test(
  "claim expiry: admission evidence survives; new admissions need a current claim",
  opts,
  () =>
    withHarness(async (h) => {
      const seed = seedFrom("expiring");
      const a = await buildBundle({ seed, title: "Admitted before expiry" });
      const expires = new Date(Date.now() + 3000);
      const first = await submit(h, qualifying(h, a, seed, expires));
      assertEquals(first.status, 201, JSON.stringify(first.body));

      const expired = signClaim(seed, { type: "domain", id: "lab.example" }, new Date(Date.now() - 1000));
      hostDomainClaim(h.hosts, "lab.example", expired);
      await new Promise((r) => setTimeout(r, 3500));
      const b = await buildBundle({ seed, title: "After expiry" });
      const later = await submit(h, {
        id: b.id,
        descriptors: [publishArchive(h.hosts, "b.test", b)],
        account: { type: "domain", id: "lab.example" },
      });
      assertEquals(later.status, 200);
      assertEquals(later.body.reason, "no_qualifying_association");

      const again = await submit(h, { id: a.id, descriptors: [publishArchive(h.hosts, "archive.test", a)] });
      assertEquals(again.status, 200);
      assertEquals(again.body.status, "accepted");
    }),
);

Deno.test("citations are stored with library target keys", opts, () =>
  withHarness(async (h) => {
    const target = "a".repeat(64);
    const bundle = await buildBundle({
      title: "Citing",
      citations: [{ target: `sci:sha256:${target}`, relations: ["uses"] }, { target: "doi:10.1000/XYZ" }],
    });
    const r = await submit(h, qualifying(h, bundle));
    assertEquals(r.status, 201, JSON.stringify(r.body));
    const rows = await h.tdb.admin`select position, target_key from sciscape_private.citations order by position`;
    assertEquals(rows.map((x) => x.target_key), [`sci:sha256:${target}`, "doi:10.1000/xyz"]);
  }));

Deno.test("request validation and gateway authentication", opts, () =>
  withHarness(async (h) => {
    const bundle = corpusMinimal();
    const d = "https://archive.test/a.json";
    assertEquals((await submit(h, { id: bundle.id, descriptors: [d], extra: 1 })).status, 400);
    assertEquals((await submit(h, { id: bundle.id, descriptors: [] })).status, 400);
    assertEquals((await submit(h, '{"id":"x","id":"y","descriptors":[]}')).status, 400);
    const many = Array.from({ length: 11 }, (_, i) => `https://a${i}.test/d.json`);
    assertEquals((await submit(h, { id: bundle.id, descriptors: many })).status, 413);
    const handler = createHandler(() => h.deps);
    const noSecret = await handler(
      new Request("http://f/", {
        method: "POST",
        headers: { "content-type": "application/json", "x-sciscape-client-ip": "192.0.2.1" },
        body: "{}",
      }),
    );
    assertEquals(noSecret.status, 401);
    const wrong = await handler(
      jsonRequest("submit-publication", {}, "1.2.3.4", { "x-sciscape-gateway-secret": "nope" }),
    );
    assertEquals(wrong.status, 401);
    const noIp = await handler(jsonRequest("submit-publication", { id: bundle.id, descriptors: [d] }, "", {}));
    assertEquals(noIp.status, 400);
    const blocked = "192.0.2.99";
    await h.tdb.admin`select sciscape_private.block('requester', '192.0.2.0/24', 'test', 'tester')`;
    const refused = await submit(h, { id: bundle.id, descriptors: [d] }, blocked);
    assertEquals(refused.status, 403);
    assertEquals(refused.body.error.reason, "requester_blocked");
  }));

Deno.test(
  "repeat timestamp retention failure preserves the committed success response",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const request = qualifying(h, bundle);
      const first = await submit(h, request);
      h.hosts.set(`https://archive.test/bundles/${bundle.id}.tsr`, fixture("timestamp/one.tsr"));
      const brokenDb = {
        ...h.deps.db,
        call: (fn: string, args?: Parameters<typeof h.deps.db.call>[1]) => {
          if (fn === "record_timestamp_proof") throw new Error("temporary database failure");
          return h.deps.db.call(fn, args);
        },
      } as typeof h.deps.db;
      const res = await createHandler(() => ({ ...h.deps, db: brokenDb }))(
        jsonRequest("submit-publication", request, freshIp()),
      );
      assertEquals(res.status, 200);
      assertEquals((await res.json()).accepted_at, first.body.accepted_at);
      assertEquals((await submit(h, request)).body.status, "accepted");
      assertEquals(await h.deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sha256(bundle.signature))]), 1);
    }),
);

Deno.test(
  "broken first archive bundle route does not block optional entry proof from admission",
  opts,
  () =>
    withHarness(async (h) => {
      const bundle = corpusMinimal();
      const first = publishArchive(h.hosts, "first.test", bundle, { entry: true });
      h.hosts.set(
        first,
        JSON.stringify({
          schema: "sci-archive/0.1",
          entry_url: "https://first.test/files/{id}/{+path}",
          bundle_url: "https://first.test:99999/bundles/{id}.zip",
        }),
      );
      h.hosts.set(`https://first.test/files/${bundle.id}/manifest.json.sig.tsr`, fixture("timestamp/one.tsr"));
      const request = qualifying(h, bundle);
      request.descriptors.unshift(first);
      const r = await submit(h, request);
      assertEquals(r.status, 201, JSON.stringify(r.body));
      assertEquals(await h.deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sha256(bundle.signature))]), 1);
    }),
);

/** Serve lab.example's claim from `target` (a path on another host) via 308s from the apex. */
function redirectedClaim(h: Harness, bundle: TestBundle, location: (path: string) => string) {
  const descriptor = publishArchive(h.hosts, "archive.test", bundle);
  const c = signClaim(CORPUS_SEED, { type: "domain", id: "lab.example" }, daysFromNow(30));
  for (const suffix of [".json", ".json.sig"]) {
    const path = `/.well-known/sci/keys/${c.x}${suffix}`;
    h.hosts.set(`https://lab.example${path}`, { status: 308, headers: { location: location(path) } });
  }
  return { c, request: { id: bundle.id, descriptors: [descriptor], account: { type: "domain", id: "lab.example" } } };
}

Deno.test(
  "a domain claim redirected from the apex to www on the same path qualifies",
  opts,
  () =>
    withHarness(async (h) => {
      const { c, request } = redirectedClaim(h, corpusMinimal(), (path) => `https://www.lab.example${path}`);
      hostDomainClaim(h.hosts, "www.lab.example", c);
      const r = await submit(h, request);
      assertEquals(r.status, 201, JSON.stringify(r.body));
      assertEquals(r.body.status, "accepted");
    }),
);

for (
  const [name, target, host] of [
    ["another site", (path: string) => `https://shared.example${path}`, "shared.example"],
    ["a lookalike host", (path: string) => `https://evillab.example${path}`, "evillab.example"],
    ["another path in the domain", () => "https://www.lab.example/uploads/claim.json", "www.lab.example"],
    ["plain HTTP in the domain", (path: string) => `http://www.lab.example${path}`, "www.lab.example"],
  ] as const
) {
  Deno.test(`a domain claim redirected to ${name} does not qualify`, opts, () =>
    withHarness(async (h) => {
      const { c, request } = redirectedClaim(h, corpusMinimal(), target);
      hostDomainClaim(h.hosts, host, c);
      h.hosts.set("https://www.lab.example/uploads/claim.json", c.claim);
      const r = await submit(h, request);
      assertEquals(r.body.reason, "no_qualifying_association", JSON.stringify(r.body));
    }));
}

for (
  const provider of [
    {
      type: "github",
      id: "octolab",
      files: "https://raw.githubusercontent.com/octolab/.github/main/sci/keys/",
      repo: "https://github.com/octolab/.github",
      owned: { status: 200 },
      alias: { status: 301, headers: { location: "https://github.com/another/.github" } },
    },
    {
      type: "huggingface",
      id: "OctoLab",
      files: "https://huggingface.co/spaces/OctoLab/README/resolve/main/sci/keys/",
      repo: "https://huggingface.co/api/spaces/OctoLab/README",
      owned: JSON.stringify({ id: "OctoLab/README" }),
      alias: JSON.stringify({ id: "octolab/README" }),
    },
  ]
) {
  Deno.test(
    `${provider.type} claim admits an existing location only after key and repository verification`,
    opts,
    () =>
      withHarness(async (h) => {
        const bundle = await buildBundle();
        const account = { type: provider.type, id: provider.id };
        const request = { id: bundle.id, descriptors: [publishArchive(h.hosts, "archive.test", bundle)], account };
        const claim = signClaim(CORPUS_SEED, account, daysFromNow(30));
        const url = `${provider.files}${claim.x}.json`;
        const wrong = signClaim(seedFrom("other"), account, daysFromNow(30));
        h.hosts.set(url, wrong.claim);
        h.hosts.set(url + ".sig", wrong.signature);
        h.hosts.set(provider.repo, provider.owned);
        assertEquals((await submit(h, request)).body.status, "locations_recorded");
        h.hosts.set(url, claim.claim);
        h.hosts.set(url + ".sig", claim.signature);
        // Pre-upgrade checks verified signed files only. They must not bypass canonical ownership.
        await h.deps.db.call("record_account_claim", [sqlArg.bytea(claim.claim), sqlArg.bytea(claim.signature)]);
        for (const status of [403, 503]) {
          h.hosts.set(provider.repo, { status });
          const deferred = await submit(h, request);
          assertEquals(deferred.body.status, "locations_recorded");
          assertMatch(deferred.body.message, /retry/i);
          const [row] = await h.tdb
            .admin`select invalidated_at from sciscape_private.account_claims where key_x = ${claim.x}`;
          assertEquals(row.invalidated_at, null, "provider outages preserve retained evidence");
        }
        h.hosts.set(provider.repo, provider.alias);
        assertEquals((await submit(h, request)).body.status, "locations_recorded");
        h.hosts.set(provider.repo, provider.owned);
        if (provider.type === "github") {
          h.hosts.set("https://raw.githubusercontent.com/other/.github/main/claim", claim.claim);
          h.hosts.set(url, {
            status: 302,
            headers: { location: "https://raw.githubusercontent.com/other/.github/main/claim" },
          });
          assertEquals((await submit(h, request)).body.status, "locations_recorded");
          h.hosts.set(url, claim.claim);
        }
        const admitted = await submit(h, request);
        assertEquals(admitted.status, 201, JSON.stringify(admitted.body));
        assertEquals(admitted.body.status, "accepted");
      }),
  );
}

Deno.test(
  "GitHub checks both authorized repositories before deciding a claim has lapsed",
  opts,
  () =>
    withHarness(async (h) => {
      const account = { type: "github", id: "octolab" };
      const current = signClaim(CORPUS_SEED, account, daysFromNow(30));
      const primary = `https://raw.githubusercontent.com/octolab/octolab/main/sci/keys/${current.x}.json`;
      const alternate = `https://raw.githubusercontent.com/octolab/.github/main/sci/keys/${current.x}.json`;
      h.hosts.set("https://github.com/octolab/octolab", { status: 200 });
      h.hosts.set("https://github.com/octolab/.github", { status: 200 });
      h.hosts.set(alternate, current.claim);
      h.hosts.set(alternate + ".sig", current.signature);
      const verify = () => checkClaim(account, current.x, h.deps);
      for (
        const old of [
          signClaim(seedFrom("wrong"), account, daysFromNow(30)),
          signClaim(CORPUS_SEED, account, daysFromNow(-1)),
        ]
      ) {
        h.hosts.set(primary, old.claim);
        h.hosts.set(primary + ".sig", old.signature);
        assertEquals((await verify()).kind, "verified");
      }
      h.hosts.set(alternate, { status: 503 });
      assertEquals((await verify()).kind, "unavailable");
      h.hosts.delete(alternate);
      assertEquals(await verify(), { kind: "invalid", detail: "claim.expired" });
      h.hosts.set("https://github.com/octolab/octolab", {
        status: 301,
        headers: { location: "https://github.com/other/octolab" },
      });
      assertEquals((await verify()).kind, "missing");
    }),
);
