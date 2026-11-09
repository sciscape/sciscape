// Run the actual vendored bundle on the older deployed Edge runtime, offline.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifyTimestampFile } from '../../supabase/functions/_shared/sci/sci.bundle.js';
import { FREETSA_CA_PEM } from '../../supabase/functions/_shared/tsa/freetsa_cacert.ts';

const fixture = async (name) => new Uint8Array(await readFile(new URL(`fixtures/freetsa-ecdsa/${name}`, import.meta.url)));
const proof = await fixture('proof.tsr');
const signature = await fixture('signature.bin');
const trust = {
  trustAnchors: [FREETSA_CA_PEM],
  verificationTime: new Date('2026-11-09T07:00:00Z'),
  revocationPolicy: 'crl_if_available',
};
assert.equal((await verifyTimestampFile(proof, signature, trust)).outcome, 'valid');
const altered = proof.slice();
altered[altered.length - 1] ^= 1;
assert.equal((await verifyTimestampFile(altered, signature, trust)).outcome, 'invalid');
const wrongSignature = signature.slice();
wrongSignature[0] ^= 1;
assert.equal((await verifyTimestampFile(proof, wrongSignature, trust)).outcome, 'invalid');
assert.equal((await verifyTimestampFile(proof, signature, { ...trust, trustAnchors: [] })).outcome, 'untrusted');
console.log('Vendored SCI verifies the real FreeTSA ECDSA proof and rejects invalid proofs.');
