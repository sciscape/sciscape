// @vitest-environment jsdom

import { bytesSource, verifyZipBundle } from '@sci/core';
import { expect, it } from 'vitest';
import { openRemote, remoteView, type VerifiedView } from '../../src/client/model.ts';
import { promptDraftFiles } from '../../src/client/prompt-author.ts';
import { readPromptPack } from '../../src/client/prompt-packs.ts';
import { launchPrompt, PROMPT_PACK_PATH, parsePromptPack } from '../../src/shared/prompt-pack.ts';
import { DESCRIPTOR, makeBundle, mockNet } from './bundle.ts';

const campaign = 'a'.repeat(64);
const pack = {
  version: 1 as const,
  requirements: 'Python',
  orchestrator: 'Plan a matched test.',
  agents: [{ role: 'Researcher', prompt: 'Test the claim.' }],
};
function bundle(payload: unknown = pack) {
  return makeBundle({
    readme: '# Prompt pack',
    sci: {
      title: 'Test pack',
      abstract: 'Proposed test workflow',
      categories: [{ scheme: 'sciscape', code: 'prompt' }],
      citations: [{ target: `sci:sha256:${campaign}` }],
    },
    files: { [PROMPT_PACK_PATH]: new TextEncoder().encode(JSON.stringify(payload)) },
  });
}
it('verifies signed prompt bytes and refuses tampered content', async () => {
  const b = bundle();
  const net = mockNet(b);
  const opened = await openRemote([DESCRIPTOR], b.id, net.fetch);
  if (opened.kind !== 'opened') throw new Error('Could not open');
  expect(await readPromptPack(await remoteView(opened.publication, opened.files), campaign)).toEqual(pack);
  const badNet = mockNet(b, { [`https://archive.test/p/${b.id}/${PROMPT_PACK_PATH}`]: () => new Response('{"version":1}') });
  const bad = await openRemote([DESCRIPTOR], b.id, badNet.fetch);
  if (bad.kind !== 'opened') throw new Error('Could not open');
  await expect(readPromptPack(await remoteView(bad.publication, bad.files), campaign)).rejects.toThrow();
});
it('requires a signed campaign citation and a bounded, supported file', async () => {
  const b = bundle();
  const verified = await verifyZipBundle(bytesSource(b.zip), { retain: () => true });
  const view = {
    metadata: verified.metadata,
    manifest: verified.manifest,
    readFile: async (path: string) => b.files.get(path) ?? new Uint8Array(),
  } as VerifiedView;
  await expect(readPromptPack(view, 'b'.repeat(64))).rejects.toThrow('cite');
  const oversized = { ...view, manifest: { ...view.manifest, files: new Map([[PROMPT_PACK_PATH, { bytes: 200000, sha256: '' }]]) } };
  await expect(readPromptPack(oversized, campaign)).rejects.toThrow('oversized');
  expect(() => parsePromptPack({ ...pack, version: 2 })).toThrow();
  expect(() => parsePromptPack({ ...pack, agents: [...pack.agents, { role: 'researcher', prompt: 'Duplicate' }] })).toThrow();
  expect(() => parsePromptPack({ ...pack, orchestrator: '' })).toThrow();
});
it('generates an unsigned, attributed publication draft and branch-specific handoff', () => {
  const files = promptDraftFiles(campaign, 'A reusable workflow', 'Proposed template', pack);
  expect([...files.keys()]).toEqual(['README.md', PROMPT_PACK_PATH, 'sci.json']);
  const metadata = JSON.parse(new TextDecoder().decode(files.get('sci.json')));
  expect(metadata.categories).toEqual([{ scheme: 'sciscape', code: 'prompt' }]);
  expect(metadata.citations).toEqual([{ target: `sci:sha256:${campaign}` }]);
  const launch = launchPrompt(pack, {
    campaign: 'https://sciscape.io/p/root',
    direction: 'sci:sha256:branch',
    title: 'Memory controls',
    source: 'https://sciscape.io/p/pack',
    resources: '2 agents; 1 hour',
  });
  expect(launch).toContain('sci:sha256:branch');
  expect(launch).toContain('2 agents; 1 hour');
  expect(launch).toContain('https://sciscape.io/p/pack');
  expect(launch).toContain('Test the claim.');
});
