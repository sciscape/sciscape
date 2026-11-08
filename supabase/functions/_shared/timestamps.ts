import {
  hash,
  Incomplete,
  Invalid,
  verifyProofs,
  type ObjectValue,
} from "@sci/protocol";
import { OctetString } from "asn1js";
import { AlgorithmIdentifier, MessageImprint, TimeStampReq } from "pkijs";
import { FREETSA_ROOT } from "./freetsa.ts";
import type { Repository } from "./store.ts";
import type { Transport } from "./transport.ts";
export async function retain(
  store: Repository,
  transport: Transport,
  id: string,
  raw: Uint8Array,
): Promise<ObjectValue> {
  const signature = await store.timestampSignature(id);
  if (!signature) throw new Invalid("publication_not_admitted");
  const crl = await transport.get(
    "https://www.freetsa.org/crl/root_ca.crl",
    1048576,
  );
  const checked = await verifyProofs(raw, signature, {
    anchors: [FREETSA_ROOT],
    crls: [crl],
    now: new Date(),
  });
  const proofs = checked.proofs
    .filter((p: ObjectValue) => p.result === "verified")
    .map((p: ObjectValue) => {
      const value = raw.slice(p.offset, p.offset + p.bytes);
      return { digest: hash(value), raw: value, result: p };
    });
  const retained = await store.retainProofs(id, hash(signature), proofs);
  return { id, retained_count: retained, checks: checked };
}
export async function acquire(
  store: Repository,
  transport: Transport,
  id: string,
): Promise<ObjectValue> {
  const signature = await store.timestampSignature(id);
  if (!signature) throw new Invalid("publication_not_admitted");
  if (!transport.post) throw new Incomplete("TSA transport unavailable");
  const imprint = Uint8Array.from(hash(signature).match(/../g)!, (s) =>
    parseInt(s, 16),
  );
  const query = new TimeStampReq({
    version: 1,
    messageImprint: new MessageImprint({
      hashAlgorithm: new AlgorithmIdentifier({
        algorithmId: "2.16.840.1.101.3.4.2.1",
      }),
      hashedMessage: new OctetString({ valueHex: imprint.buffer }),
    }),
    certReq: true,
  });
  const raw = await transport.post(
    "https://freetsa.org/tsr",
    new Uint8Array(query.toSchema().toBER(false)),
  );
  const retained = await retain(store, transport, id, raw);
  if (!retained.retained_count) throw new Invalid("no_trusted_timestamp");
  return retained;
}
