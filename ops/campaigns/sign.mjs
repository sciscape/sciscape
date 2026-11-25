#!/usr/bin/env node
// Prepare exact signed bytes locally; never sends the key or submits a campaign.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const options = {};
for (let i = 0; i < args.length; i += 2) {
  const name = args[i];
  if (!['--key', '--input', '--output'].includes(name) || !args[i + 1] || Object.hasOwn(options, name)) {
    throw new Error('Usage: node ops/campaigns/sign.mjs --key KEY.pem --input draft.json --output NEW_DIRECTORY');
  }
  options[name] = args[i + 1];
}
if (Object.keys(options).length !== 3) throw new Error('Required: --key, --input, --output');
const key = createPrivateKey(readFileSync(options['--key']));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Use your existing Ed25519 SCI signing key');
const draft = JSON.parse(readFileSync(options['--input'], 'utf8'));
const fields = ['slug', 'revision', 'title', 'question', 'summary', 'status', 'publications'];
if (!draft || Array.isArray(draft) || Object.keys(draft).some((f) => ![...fields, 'main_result', 'tree'].includes(f)) || fields.some((f) => !Object.hasOwn(draft, f))) {
  throw new Error(`Draft requires (plus optional main_result and tree): ${fields.join(', ')}`);
}
const bytes = Buffer.from(`${JSON.stringify({ schema: 'sciscape-campaign/0.1', public_key: createPublicKey(key).export({ format: 'jwk' }), ...draft }, null, 2)}\n`);
const signature = sign(null, bytes, key);
// A new directory prevents accidental replacement of an already submitted record.
mkdirSync(options['--output'], { mode: 0o755 });
writeFileSync(join(options['--output'], 'campaign.json'), bytes, { flag: 'wx' });
writeFileSync(join(options['--output'], 'campaign.json.sig'), signature, { flag: 'wx' });
console.log('Wrote campaign.json and campaign.json.sig. Keep these exact files for retries.');
