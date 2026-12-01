// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { openRemote, remoteView, verifyLocalZip } from '../../src/client/model.ts';
import { PublicationRenderer } from '../../src/client/view.ts';
import { DESCRIPTOR, makeBundle, mockNet } from './bundle.ts';

const path = 'files/sciscape/agents.json';

function bundleWith(record?: string) {
  return makeBundle({
    sci: { title: 'Example', abstract: 'A' },
    readme: 'Paper text',
    files: record === undefined ? {} : { [path]: new TextEncoder().encode(record) },
  });
}

async function paper(record?: string) {
  const bundle = bundleWith(record);
  return verifyLocalZip(new NodeBlob([bundle.zip]) as unknown as Blob, bundle.id);
}

describe('publisher-reported research agents', () => {
  it.each(['reader', 'publication'] as const)('shows tool and model from a signed bundle in %s mode', async (mode) => {
    const view = await paper(JSON.stringify({ agents: [{ tool: 'Codex', model: 'example-model-1' }, { tool: '<b>Other tool</b>' }] }));
    const sidebar = document.createElement('aside');
    const renderer = new PublicationRenderer(view, { mode, sidebar });
    await renderer.render();
    const section = sidebar.querySelector('section');
    expect(section?.querySelector('h2')?.textContent).toBe('Research agents');
    expect(section?.textContent).toContain('Publisher-reported');
    expect(Array.from(section?.querySelectorAll('li') ?? [], (li) => li.textContent)).toEqual([
      'Codex · example-model-1',
      '<b>Other tool</b>',
    ]);
    expect(section?.querySelector('b')).toBeNull();
  });

  it.each([
    ['absent', undefined, 0],
    ['oversized', ' '.repeat(8193), 0],
    ['malformed', '{', 1],
    ['invalid entry', '{"agents":[{"tool":"Codex"},{"tool":"Other","model":42}]}', 1],
  ] as const)('reads the paper with an %s disclosure', async (_name, record, reads) => {
    const view = await paper(record);
    const read = vi.spyOn(view, 'readFile');
    const renderer = new PublicationRenderer(view, { mode: 'reader' });
    await renderer.render();
    expect(read).toHaveBeenCalledTimes(reads);
    expect(renderer.root.textContent).toContain('Paper text');
    expect(renderer.root.textContent).not.toContain('Publisher-reported');
  });

  it.each([false, true])('checks the remote disclosure against the signed manifest (tampered=%s)', async (tampered) => {
    const bundle = bundleWith('{"agents":[{"tool":"Codex","model":"model-a"}]}');
    const url = `https://archive.test/p/${bundle.id}/${path}`;
    const net = mockNet(bundle, tampered ? { [url]: () => new Response('{"agents":[{"tool":"Codex","model":"model-b"}]}') } : {});
    const opened = await openRemote([DESCRIPTOR], bundle.id, net.fetch);
    if (opened.kind !== 'opened') throw new Error('Test archive did not open');
    const view = await remoteView(opened.publication, opened.files);
    const renderer = new PublicationRenderer(view, { mode: 'publication' });
    await renderer.render();
    await vi.waitFor(() => expect(opened.files.state(path)).toBe(tampered ? 'failed' : 'verified'));
    expect(renderer.root.textContent).toContain('Paper text');
    expect(renderer.root.textContent?.includes('Codex · model-a')).toBe(!tampered);
    expect(renderer.root.textContent).not.toContain('model-b');
  });
});
