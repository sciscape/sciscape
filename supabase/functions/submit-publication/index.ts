import {
  citationKey,
  Invalid,
  keys,
  parseJSON,
  type ObjectValue,
  type Publication,
} from "@sci/protocol";
import { error, json, validID } from "../_shared/http.ts";
import { claim, retrieve } from "../_shared/publications.ts";
import type { Repository } from "../_shared/store.ts";
import { externalURL, type Transport } from "../_shared/transport.ts";

export async function handle(
  request: Request,
  raw: Uint8Array,
  store: Repository,
  transport: Transport,
  ip: string,
): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return error("content_type", 400);
  const o = parseJSON(raw);
  keys(o, ["id", "descriptors"], ["account"]);
  if (
    !validID(o.id) ||
    !Array.isArray(o.descriptors) ||
    !o.descriptors.length ||
    o.descriptors.length > 8 ||
    !o.descriptors.every((s: unknown) => typeof s === "string") ||
    new Set(o.descriptors).size !== o.descriptors.length
  )
    throw new Invalid("submission fields");
  for (const d of o.descriptors) externalURL(d);
  const token = crypto.randomUUID();
  if (!(await store.acquire(o.id, token, ip))) {
    const r = error("busy", 429);
    r.headers.set("retry-after", "1");
    return r;
  }
  try {
    if ((await store.state(o.id)).blocked) return error("policy_refused", 403);
    let verified: Publication | undefined;
    const passed: string[] = [];
    const failures: ObjectValue[] = [];
    for (const d of o.descriptors) {
      try {
        const p = await retrieve(transport, d, o.id);
        if (!p.baseline) return error("not_baseline", 403);
        verified = p;
        passed.push(d);
      } catch (e) {
        failures.push({
          descriptor: d,
          error: e instanceof Invalid ? "invalid" : "unavailable",
        });
      }
    }
    if (!verified)
      return error(
        failures.every((f) => f.error === "invalid")
          ? "verification_failed"
          : "sources_unavailable",
        failures.every((f) => f.error === "invalid") ? 422 : 503,
      );
    const evidence =
      o.account &&
      !(await store.revocation(
        verified.manifest.public_key.x,
        "revocation.json",
      ))
        ? await claim(transport, o.account, verified)
        : null;
    // Derived target keys are stored separately from signed sci.json bytes.
    verified.metadata = {
      ...verified.metadata,
      citations: (verified.metadata.citations ?? []).map((c: ObjectValue) => ({
        ...c,
        target_key: citationKey(c.target),
      })),
    };
    const result = await store.admit(
      verified,
      passed,
      evidence ? [evidence] : [],
      token,
    );
    const status = result.new_admission ? 201 : 200;
    delete result.new_admission;
    return json(
      {
        ...result,
        publication_url: "https://sciscape.io/p/" + o.id,
        source_failures: failures,
      },
      status,
    );
  } finally {
    await store.release(o.id, token);
  }
}
