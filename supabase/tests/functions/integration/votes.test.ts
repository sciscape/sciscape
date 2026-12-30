import { assertEquals } from "@std/assert";
import { publicJwkFromSeed, signEd25519 } from "../../../functions/_shared/sci.ts";
import { createHandler as publicationHandler } from "../../../functions/submit-publication/handler.ts";
import { createHandler } from "../../../functions/submit-vote/handler.ts";
import { SKIP_DB } from "../helpers/db.ts";
import { buildBundle, CORPUS_SEED, daysFromNow, seedFrom, signClaim } from "../helpers/fixtures.ts";
import { freshIp, hostDomainClaim, jsonRequest, multipartRequest, publishArchive, setup } from "../helpers/harness.ts";

Deno.test(
  "signed vote admission, concurrency, withdrawals and domain evidence",
  {
    ignore: SKIP_DB,
    sanitizeResources: false,
    sanitizeOps: false,
  },
  async () => {
    const h = await setup();
    try {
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
      const seed = seedFrom("reviewer");
      const key = publicJwkFromSeed(seed);
      hostDomainClaim(
        h.hosts,
        "reviewer.example",
        signClaim(
          seed,
          { type: "domain", id: "reviewer.example" },
          daysFromNow(30),
        ),
      );
      const handler = createHandler(() => h.deps);
      const send = (
        value: number,
        revision: number,
        account?: string | { type: string; id: string },
        target = paper.id,
        ip = freshIp(),
        tamper = false,
      ) => {
        const record = new TextEncoder().encode(
          JSON.stringify({
            schema: "sciscape-vote/0.1",
            public_key: key,
            target: `sci:sha256:${target}`,
            value,
            revision,
            reason: "Reproduced the result.",
          }),
        );
        const signature = signEd25519(seed, record);
        if (tamper) signature[0] ^= 1;
        const parts: [string, Uint8Array | string][] = [["vote.json", record], [
          "vote.json.sig",
          signature,
        ]];
        if (account) {
          parts.push([
            "account.json",
            JSON.stringify(typeof account === "string" ? { type: "domain", id: account } : account),
          ]);
        }
        return handler(multipartRequest("submit-vote", parts, ip));
      };
      assertEquals(
        (await send(1, 1)).status,
        422,
        "unknown key needs a claim hint",
      );
      const siteAccount = { type: "domain", id: "sci.reviewer.chatgpt.site" };
      const review = await buildBundle({ title: "A publication from the reviewer", seed });
      const siteArchive = publishArchive(h.hosts, siteAccount.id, review);
      hostDomainClaim(h.hosts, siteAccount.id, signClaim(seed, siteAccount, daysFromNow(30)));
      const siteAdmission = await publicationHandler(() => h.deps)(
        jsonRequest("submit-publication", {
          id: review.id,
          descriptors: [siteArchive],
          account: siteAccount,
        }, freshIp()),
      );
      assertEquals(siteAdmission.status, 201, await siteAdmission.text());
      assertEquals((await send(1, 1, siteAccount)).status, 400, "a Site account hint does not qualify for voting");
      assertEquals((await send(1, 1)).status, 422, "a cached Site claim does not qualify for voting");
      assertEquals(
        (await send(1, 1, "reviewer.example", paper.id, freshIp(), true))
          .status,
        422,
        "invalid signature",
      );
      assertEquals(
        (await send(1, 1, "sub.reviewer.example")).status,
        400,
        "subdomain does not qualify",
      );
      const first = await send(1, 1, "reviewer.example");
      assertEquals(first.status, 201, await first.text());
      const claimUrl = `https://reviewer.example/.well-known/sci/keys/${key.x}.json`;
      const initialHits = h.hosts.hitCount(claimUrl);
      assertEquals((await send(1, 1)).status, 200, "exact retry is idempotent");
      assertEquals(h.hosts.hitCount(claimUrl), initialHits, "public replay reuses a fresh claim");
      const outcomes = await Promise.all([send(1, 2), send(-1, 2)]);
      assertEquals(
        outcomes.map((r) => r.status).sort(),
        [201, 409],
        "same revision serializes across concurrent submissions",
      );
      assertEquals((await send(-1, 3)).status, 201);
      const [counts] = await h.tdb
        .admin`select upvotes, downvotes, vote_score from sciscape_catalog_v1.publications where id = ${paper.id}`;
      assertEquals(Number(counts.downvotes), 1);
      assertEquals(Number(counts.vote_score), -1);
      const [stored] = await h.tdb
        .admin`select * from sciscape_catalog_v1.votes where publication_id = ${paper.id}`;
      assertEquals(stored.eligible_domains, ["reviewer.example"]);
      assertEquals(stored.reason, "Reproduced the result.");
      const decoded = JSON.parse(atob(stored.record_base64));
      assertEquals(decoded.public_key.x, key.x);
      assertEquals(atob(stored.signature_base64).length, 64);
      assertEquals((await send(1, 4, undefined, "f".repeat(64))).status, 404);
      // An unchanged signed record can attach new evidence, including concurrent retries.
      hostDomainClaim(
        h.hosts,
        "additional.example",
        signClaim(
          seed,
          { type: "domain", id: "additional.example" },
          daysFromNow(30),
        ),
      );
      const retries = await Promise.all([
        send(-1, 3, "additional.example"),
        send(-1, 3, "additional.example"),
      ]);
      for (const retry of retries) {
        assertEquals(retry.status, 200);
        assertEquals(await retry.json(), {
          id: stored.id,
          revision: 3,
          created: false,
        });
      }
      const [renewed] = await h.tdb
        .admin`select * from sciscape_catalog_v1.votes where publication_id = ${paper.id}`;
      assertEquals(renewed.eligible_domains, [
        "additional.example",
        "reviewer.example",
      ]);
      assertEquals(renewed.record_base64, stored.record_base64);
      assertEquals(renewed.signature_base64, stored.signature_base64);
      const [links] = await h.tdb
        .admin`select count(*) from sciscape_private.vote_claims where vote_id = ${stored.id}`;
      assertEquals(Number(links.count), 2);
      // A retained account is rediscovered without a hint after invalidation, using its new hosted claim.
      await h.tdb
        .admin`update sciscape_private.account_claims set invalidated_at = now() where key_x = ${key.x} and account_id = 'reviewer.example'`;
      hostDomainClaim(
        h.hosts,
        "reviewer.example",
        signClaim(
          seed,
          { type: "domain", id: "reviewer.example" },
          daysFromNow(60),
        ),
      );
      assertEquals((await send(-1, 3)).status, 200);
      const [restored] = await h.tdb
        .admin`select * from sciscape_catalog_v1.votes where publication_id = ${paper.id}`;
      assertEquals(restored.eligible_domains, [
        "additional.example",
        "reviewer.example",
      ]);
      assertEquals(restored.id, stored.id);
      // Failed background rechecks are cooled down across replaying IPs; hints can recover immediately.
      await h.tdb
        .admin`update sciscape_private.account_claims set invalidated_at = now() where key_x = ${key.x} and account_id = 'reviewer.example'`;
      await h.tdb.admin`delete from sciscape_private.rate_limits where bucket like 'vote-recheck:%'`;
      h.hosts.delete(claimUrl);
      assertEquals((await send(-1, 3)).status, 200);
      const failedHits = h.hosts.hitCount(claimUrl);
      assertEquals((await send(-1, 3)).status, 200);
      assertEquals(h.hosts.hitCount(claimUrl), failedHits, "invalidated account rechecks have a cooldown");
      hostDomainClaim(
        h.hosts,
        "reviewer.example",
        signClaim(seed, { type: "domain", id: "reviewer.example" }, daysFromNow(90)),
      );
      assertEquals((await send(-1, 3, "reviewer.example")).status, 200);
      assertEquals(h.hosts.hitCount(claimUrl), failedHits + 1, "explicit hint bypasses background cooldown");
      const ip = freshIp();
      assertEquals((await send(-1, 3, undefined, paper.id, ip)).status, 200);
      assertEquals((await send(-1, 3, undefined, paper.id, ip)).status, 429);
      await h.tdb
        .admin`update sciscape_private.account_claims set expires_at = now() - interval '1 day' where key_x = ${key.x}`;
      assertEquals(
        (await send(0, 4)).status,
        201,
        "withdrawal works after domain claim expiry",
      );
      assertEquals(
        (await send(-1, 3)).status,
        409,
        "old signed vote cannot undo withdrawal",
      );
      const [after] = await h.tdb
        .admin`select vote_score from sciscape_catalog_v1.publications where id = ${paper.id}`;
      assertEquals(Number(after.vote_score), 0);
      const [events] = await h.tdb
        .admin`select count(*) from sciscape_private.vote_events where key_x = ${key.x}`;
      assertEquals(Number(events.count), 4);
      for (
        const [type, url, api, metadata] of [
          [
            "github",
            "https://raw.githubusercontent.com/reviewlab/reviewlab/main",
            "https://github.com/reviewlab/reviewlab",
            { status: 200 },
          ],
          [
            "huggingface",
            "https://huggingface.co/spaces/reviewlab/README/resolve/main",
            "https://huggingface.co/api/spaces/reviewlab/README",
            JSON.stringify({ id: "reviewlab/README" }),
          ],
        ] as const
      ) {
        const account = { type, id: "reviewlab" };
        const claim = signClaim(seed, account, daysFromNow(30));
        h.hosts.set(`${url}/sci/keys/${key.x}.json`, claim.claim);
        h.hosts.set(`${url}/sci/keys/${key.x}.json.sig`, claim.signature);
        if (type === "github") {
          assertEquals((await send(-1, 5, { type, id: "ReviewLab" })).status, 400);
          h.hosts.set(api, { status: 503 });
          const unavailable = await send(-1, 5, account);
          assertEquals(unavailable.status, 503);
          assertEquals((await unavailable.json()).error.retryable, true);
        }
        h.hosts.set(api, metadata);
        const res = await send(-1, 5, account);
        assertEquals(res.status, type === "github" ? 201 : 200, await res.text());
        const checks = h.hosts.hitCount(api);
        assertEquals((await send(-1, 5)).status, 200);
        assertEquals(h.hosts.hitCount(api), checks, "fresh provider verification is reused without a hint");
      }
      const [providerVote] = await h.tdb.admin`select eligible_accounts from sciscape_catalog_v1.votes where id =
        (select vote_id from sciscape_private.current_votes where publication_id = ${paper.id} and key_x = ${key.x})`;
      assertEquals(providerVote.eligible_accounts.filter((a: { type: string }) => a.type !== "domain"), [
        { type: "github", id: "reviewlab" },
        { type: "huggingface", id: "reviewlab" },
      ]);
    } finally {
      await h.close();
    }
  },
);
