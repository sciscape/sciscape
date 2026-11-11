import { assertEquals, assertThrows } from "@std/assert";
import { publicJwkFromSeed, signEd25519 } from "../../../functions/_shared/sci.ts";
import { verifyVote, voteRecheckBucket } from "../../../functions/submit-vote/handler.ts";
import { seedFrom } from "../helpers/fixtures.ts";

const seed = seedFrom("vote parser");
const base = {
  schema: "sciscape-vote/0.1",
  public_key: publicJwkFromSeed(seed),
  target: `sci:sha256:${"a".repeat(64)}`,
  value: 1,
  revision: 1,
};
function verify(v: unknown) {
  const bytes = new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
  return verifyVote(bytes, signEd25519(seed, bytes));
}

Deno.test("vote signature binds target, value, revision, reason and review; no domain field", () => {
  assertEquals(verify({ ...base, reason: "A useful result.", review: `sci:sha256:${"b".repeat(64)}` }).value, 1);
  for (const value of [-1, 0, 1]) assertEquals(verify({ ...base, value }).value, value);
  for (
    const patch of [
      { domain: "example.org" },
      { value: 2 },
      { revision: 0 },
      { revision: 2147483648 },
      { revision: 1.5 },
      { reason: " " },
      { reason: "x".repeat(1001) },
      { reason: "\u0000" },
      { review: "https://example.org" },
      { target: "a".repeat(64) },
      { schema: "sci-vote/0.1" },
    ]
  ) {
    assertThrows(() => verify({ ...base, ...patch }));
  }
  assertThrows(() => verify(JSON.stringify(base).replace('"value":1', '"value":1,"value":-1')));
  assertThrows(() => verify(JSON.stringify(base).replace('"revision":1', '"revision":1e0')));
  const bytes = new TextEncoder().encode(JSON.stringify(base));
  const sig = signEd25519(seed, bytes);
  assertThrows(() => verifyVote(new TextEncoder().encode(JSON.stringify({ ...base, value: -1 })), sig));
  assertThrows(() => verifyVote(bytes, sig.slice(1)));
});

Deno.test("vote recheck buckets fit the database limit for maximum-length domain identifiers", () => {
  const domain = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
  assertEquals(domain.length, 253);
  const account = { type: "domain", id: domain };
  const bucket = voteRecheckBucket(base.public_key.x, account);
  assertEquals(bucket.length <= 200, true);
  assertEquals(bucket, voteRecheckBucket(base.public_key.x, account));
  assertEquals(bucket === voteRecheckBucket(base.public_key.x, { ...account, id: `z${domain.slice(1)}` }), false);
  assertEquals(bucket === voteRecheckBucket(publicJwkFromSeed(seedFrom("other voter")).x, account), false);
});
