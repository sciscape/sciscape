import { Invalid, parseJSON, record } from "@sci/protocol";
import { json } from "../_shared/http.ts";
import type { Repository } from "../_shared/store.ts";
import { type Transport } from "../_shared/transport.ts";

export async function handle(
  request: Request,
  raw: Uint8Array,
  store: Repository,
  _transport: Transport,
  _ip: string,
): Promise<Response> {
  const form = await new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: raw as BodyInit,
  }).formData();
  for (const k of form.keys())
    if (
      ![
        "revocation.json",
        "revocation.json.sig",
        "revocation.json.sig.tsr",
      ].includes(k) ||
      form.getAll(k).length !== 1
    )
      throw new Invalid("multipart fields");
  const a = form.get("revocation.json"),
    b = form.get("revocation.json.sig");
  if (!(a instanceof File) || !(b instanceof File))
    throw new Invalid("revocation files required");
  const recordBytes = new Uint8Array(await a.arrayBuffer()),
    sig = new Uint8Array(await b.arrayBuffer()),
    o = parseJSON(recordBytes);
  record(recordBytes, sig, "revocation", {
    expected_public_key_x: o?.public_key?.x,
  });
  await store.revoke(o.public_key.x, recordBytes, sig);
  return json({ x: o.public_key.x, status: "revoked" });
}
