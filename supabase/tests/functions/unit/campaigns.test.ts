import { assertEquals, assertThrows } from "@std/assert";
import { publicJwkFromSeed, sha256Hex, signEd25519 } from "../../../functions/_shared/sci.ts";
import { verifyCampaign } from "../../../functions/submit-campaign/handler.ts";
import { seedFrom } from "../helpers/fixtures.ts";
const seed = seedFrom("campaign parser");
const base = {
  schema: "sciscape-campaign/0.1",
  public_key: publicJwkFromSeed(seed),
  slug: "test-question",
  revision: 1,
  title: "A question",
  question: "Does it work?",
  summary: "No results yet.",
  status: "active",
  publications: [],
};
function verify(v: unknown) {
  const bytes = new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));
  return verifyCampaign(bytes, signEd25519(seed, bytes));
}
Deno.test("campaign parser binds ownership and validates signed snapshots", () => {
  const first = verify(base);
  assertEquals(first.id, sha256Hex(new TextEncoder().encode(`${base.public_key.x}:${base.slug}`)));
  assertEquals(verify({ ...base, revision: 2, summary: "A result." }).id, first.id);
  for (const status of ["active", "paused", "completed", "archived"]) verify({ ...base, status });
  for (
    const patch of [
      { schema: "other" },
      { slug: "a/b" },
      { slug: "-bad" },
      { slug: "A" },
      { slug: "a".repeat(65) },
      { revision: 0 },
      { revision: 1.5 },
      { revision: 2147483648 },
      { title: " " },
      { question: "x".repeat(601) },
      { summary: "x".repeat(2001) },
      { summary: "\u0000" },
      { status: "solved" },
      { account: {} },
      { publications: ["https://example.org"] },
      { publications: Array(51).fill(`sci:sha256:${"a".repeat(64)}`) },
      { publications: Array(2).fill(`sci:sha256:${"a".repeat(64)}`) },
    ]
  ) assertThrows(() => verify({ ...base, ...patch }));
  verify({ ...base, publications: [`sci:sha256:${"a".repeat(64)}`] });
  assertThrows(() => verify(JSON.stringify(base).replace('"revision":1', '"revision":1e0')));
  assertThrows(() => verify(JSON.stringify(base).replace('"revision":1', '"revision":1,"revision":2')));
  const bytes = new TextEncoder().encode(JSON.stringify(base));
  const sig = signEd25519(seed, bytes);
  assertThrows(() => verifyCampaign(new TextEncoder().encode(JSON.stringify({ ...base, summary: "Tampered" })), sig));
  assertThrows(() => verifyCampaign(bytes, sig.slice(1)));
});
