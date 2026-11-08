import { Invalid, keys, parseJSON } from "@sci/protocol";
import { json, validID } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
import { type Transport } from "../_shared/transport.ts";

export async function handle(
  _request: Request,
  raw: Uint8Array,
  store: Repository,
  _transport: Transport,
  _ip: string,
): Promise<Response> {
  const o = parseJSON(raw);
  keys(o, ["id", "kind", "reason"], ["descriptor"]);
  if (
    !validID(o.id) ||
    !["content", "mirror_failure"].includes(o.kind) ||
    typeof o.reason !== "string" ||
    !o.reason.trim() ||
    o.reason.length > 2500
  )
    throw new Invalid("report fields");
  if (
    (o.kind === "mirror_failure" && typeof o.descriptor !== "string") ||
    (o.kind === "content" && "descriptor" in o)
  )
    throw new Invalid("report descriptor");
  return json(
    {
      report_id: await store.report(
        o.id,
        o.kind,
        o.descriptor ?? null,
        o.reason,
      ),
    },
    202,
  );
}
