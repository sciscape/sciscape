import {
  descriptor as archiveDescriptor,
  expandTemplate,
  hash,
  Incomplete,
  Invalid,
  keys,
  manifest,
  record,
  unzip,
  verify,
  type ObjectValue,
  type Publication,
} from "@sci/protocol";
import { getDomain } from "tldts";
import type { Claim } from "./store.ts";
import { externalURL, type Transport } from "./transport.ts";
export function expand(template: string, id: string, path = ""): string {
  return expandTemplate(template, { id, id2: id.slice(0, 2), path });
}
export async function retrieve(
  transport: Transport,
  descriptor: string,
  id: string,
): Promise<Publication> {
  externalURL(descriptor);
  const d = archiveDescriptor(
    await transport.get(descriptor, 65536),
    "archive",
  );
  if (typeof d.bundle_url === "string")
    return verify(unzip(await transport.get(expand(d.bundle_url, id))), id);
  if (typeof d.entry_url !== "string")
    throw new Invalid("archive has no manifest route");
  const mb = await transport.get(
      expand(d.entry_url, id, "manifest.json"),
      262144,
    ),
    sig = await transport.get(expand(d.entry_url, id, "manifest.json.sig"), 64);
  const m = manifest(mb, sig, id);
  let total = mb.length + sig.length;
  const entries: Record<string, Uint8Array> = {
    "manifest.json": mb,
    "manifest.json.sig": sig,
  };
  for (const [path, e] of Object.entries(m.files)) {
    total += e.bytes;
    if (total > 67108864)
      throw new Incomplete("source exceeds baseline budget");
    entries[path] = await transport.get(
      expand(d.entry_url, id, path),
      Math.max(e.bytes, 1),
    );
  }
  return verify(entries, id);
}
export async function claim(
  transport: Transport,
  hint: ObjectValue,
  p: Publication,
): Promise<Claim | null> {
  try {
    keys(hint, ["type", "id"]);
    if (hint.type !== "domain" || typeof hint.id !== "string") return null;
    if (getDomain(hint.id, { allowPrivateDomains: false }) !== hint.id)
      return null;
    const base = `https://${hint.id}/.well-known/sci/keys/${p.manifest.public_key.x}.json`;
    const raw = await transport.get(base, 65536, false),
      sig = await transport.get(base + ".sig", 64, false);
    const o = record(raw, sig, "claim", {
      expected_public_key_x: p.manifest.public_key.x,
      requested_account: hint,
      now: new Date().toISOString(),
      known_revocation: false,
      retrieved_from_account_location: true,
    });
    return {
      id: hash(raw),
      public_key: o.public_key,
      account_type: hint.type,
      account_id: hint.id,
      record: raw,
      signature: sig,
      expires: o.expires,
      qualifying: true,
    };
  } catch {
    return null;
  }
}
