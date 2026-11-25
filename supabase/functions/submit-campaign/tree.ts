/** Structural checks only: coverage and non-overlap remain the orchestrator's claims. */
import { checkText, isObject } from "../_shared/sci.ts";
import type { JsonValue } from "../_shared/sci.ts";

export function verifyTree(value: JsonValue | undefined, publications: readonly unknown[]): void {
  if (!isObject(value) || value.size !== 1 || !value.has("nodes")) throw new Error("Tree must contain nodes only");
  const nodes = value.get("nodes");
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 31) throw new Error("Tree needs 1–31 nodes");
  const byId = new Map<string, { parent: string | null; split?: string }>();
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (!isObject(node)) throw new Error("Invalid tree node");
    const required = ["id", "parent", "title", "scope", "status", "publications"];
    if (
      required.some((k) => !node.has(k)) ||
      [...node.keys()].some((k) => ![...required, "result", "split", "test"].includes(k))
    ) {
      throw new Error("Unexpected tree node fields");
    }
    const id = node.get("id"), parent = node.get("parent");
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || byId.has(id)) {
      throw new Error("Invalid or duplicate node ID");
    }
    if (parent !== null && typeof parent !== "string") throw new Error("Invalid parent");
    for (
      const [name, max] of [["title", 80], ["scope", 400], ["result", 240], ["split", 400], ["test", 400]] as const
    ) {
      if (!node.has(name)) continue;
      const text = node.get(name);
      if (typeof text !== "string") throw new Error(`Invalid node ${name}`);
      checkText(text, { controls: true, nonblank: true, maxCodePoints: max });
    }
    const status = node.get("status");
    if (!["unexplored", "testing", "supported", "ruled_out", "blocked", "inconclusive"].includes(status as string)) {
      throw new Error("Invalid node status");
    }
    if (["supported", "ruled_out", "blocked", "inconclusive"].includes(status as string) && !node.has("result")) {
      throw new Error("Evaluated or blocked nodes need a result explaining the evidence or blocker");
    }
    const refs = node.get("publications");
    if (!Array.isArray(refs) || new Set(refs).size !== refs.length || refs.some((ref) => !publications.includes(ref))) {
      throw new Error("Node publications must be unique references from the campaign publication list");
    }
    byId.set(id, { parent, split: node.get("split") as string | undefined });
    if (parent !== null) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  if ([...byId.values()].filter((n) => n.parent === null).length !== 1) throw new Error("Tree needs exactly one root");
  for (const [id, node] of byId) {
    const children = counts.get(id) ?? 0;
    if (children === 1 || (children > 0 && !node.split) || (children === 0 && node.split)) {
      throw new Error("Each split needs at least two alternatives and an explanation; leaves have no split");
    }
    const seen = new Set<string>();
    let cursor: string | null = id;
    while (cursor !== null) {
      if (seen.has(cursor)) throw new Error("Tree contains a cycle");
      seen.add(cursor);
      if (seen.size > 6) throw new Error("Tree exceeds six levels");
      const ancestor = byId.get(cursor);
      if (!ancestor) throw new Error("Unknown parent");
      cursor = ancestor.parent;
    }
  }
}
