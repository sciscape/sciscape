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

Deno.test("tiling trees validate partitions, graph bounds and evidence references", () => {
  const node = (id: string, parent: string | null) => ({
    id,
    parent,
    title: id,
    scope: "Within the tested setting.",
    status: "unexplored",
    publications: [],
  });
  const tree = {
    nodes: [
      { ...node("root", null), split: "A or not A within this scope." },
      node("a", "root"),
      node("not-a", "root"),
    ],
  };
  const check = (t: unknown, extra = {}) => verify({ ...base, tree: t, main_result: "No result yet.", ...extra });
  check(tree);
  check({ nodes: [node("root", null)] });
  const ref = `sci:sha256:${"a".repeat(64)}`;
  check({ nodes: [node("root", null), ...[]] }, { publications: [ref] });
  for (
    const invalid of [
      { nodes: [] },
      { nodes: Array(32).fill(node("root", null)) },
      { nodes: [node("root", null), node("other", null)] },
      { nodes: [node("root", null), node("a", "absent")] },
      { nodes: [node("root", null), node("a", "root")] },
      { nodes: [{ ...node("root", null), split: "No children" }] },
      { nodes: [node("root", null), node("a", "root"), node("b", "root")] },
      { nodes: [...tree.nodes, node("a", "root")] },
      { nodes: [{ ...node("root", null), status: "supported" }] },
      { nodes: [{ ...node("root", null), publications: [ref] }] },
      { nodes: [{ ...node("root", null), title: "x".repeat(81) }] },
      { nodes: [{ ...node("root", null), scope: " " }] },
      { nodes: [{ ...node("root", null), result: "\u0000" }] },
      { nodes: [{ ...node("root", null), status: "proven" }] },
      { nodes: [node("root", null)], layout: "anything" },
      { nodes: [{ ...node("root", null), arbitrary: true }] },
      {
        nodes: [
          node("root", null),
          { ...node("a", "b"), split: "test" },
          { ...node("b", "a"), split: "test" },
          node("c", "a"),
          node("d", "b"),
        ],
      },
    ]
  ) assertThrows(() => check(invalid));
  const deep: Record<string, unknown>[] = [];
  for (let i = 0; i < 7; i++) {
    deep.push({ ...node(`n${i}`, i === 0 ? null : `n${i - 1}`), ...(i < 6 ? { split: "A or not A" } : {}) });
    if (i > 0) deep.push(node(`s${i}`, `n${i - 1}`));
  }
  assertThrows(() => check({ nodes: deep }));
  assertThrows(() => check(tree, { main_result: "x".repeat(241) }));
  assertThrows(() => check(tree, { main_result: " " }));
  check({
    nodes: [{
      ...node("root", null),
      status: "supported",
      result: "Supported in the stated test.",
      publications: [ref],
    }],
  }, { publications: [ref] });
  const bytes = new TextEncoder().encode(JSON.stringify({ ...base, tree }));
  const signature = signEd25519(seed, bytes);
  const changed = structuredClone(tree);
  changed.nodes[1].title = "Changed approach";
  assertThrows(() => verifyCampaign(new TextEncoder().encode(JSON.stringify({ ...base, tree: changed })), signature));
});
