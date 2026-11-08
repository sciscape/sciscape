import { Invalid } from "@sci/protocol";
import { error, json, validID } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
import { type Transport } from "../_shared/transport.ts";

export async function handle(
  request: Request,
  raw: Uint8Array,
  store: Repository,
  transport: Transport,
  _ip: string,
): Promise<Response> {
  const form = await new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: raw as BodyInit,
  }).formData();
  for (const k of form.keys())
    if (
      !["id", "manifest.json.sig.tsr"].includes(k) ||
      form.getAll(k).length !== 1
    )
      throw new Invalid("timestamp multipart fields");
  const id = form.get("id"),
    file = form.get("manifest.json.sig.tsr");
  if (!validID(id) || !(file instanceof File))
    throw new Invalid("timestamp fields");
  if (!(await store.timestampSignature(id))) return error("not_found", 404);
  const { retain } = await import("../_shared/timestamps.ts");
  const result = await retain(
    store,
    transport,
    id,
    new Uint8Array(await file.arrayBuffer()),
  );
  return result.retained_count
    ? json(result)
    : error("no_trusted_timestamp", 422);
}
