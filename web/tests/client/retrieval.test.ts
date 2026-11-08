import { describe, expect, it } from 'vitest';
import { openRemote, remoteView } from '../../src/client/model.ts';
import { DESCRIPTOR, makeBundle, mockNet } from './bundle.ts';

const bytes = new TextEncoder().encode('a,b\n1,2\n');
const bundle = makeBundle({ readme: 'Hello', sci: { title: 'T', abstract: 'A' }, files: { 'files/a.csv': bytes, 'files/b.csv': bytes } });
const fileUrl = (path: string) => `https://archive.test/p/${bundle.id}/${path}`;
const zipUrl = 'https://archive.test/publication.zip';
const descriptor = () => Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://archive.test/p/{id}/{+path}', bundle_url: zipUrl });

async function open(fetch: (url: string, init?: RequestInit) => Promise<Response>, descriptors = [DESCRIPTOR]) {
  const outcome = await openRemote(descriptors, bundle.id, fetch);
  if (outcome.kind !== 'opened') throw new Error('Expected verified manifest');
  return remoteView(outcome.publication, outcome.files);
}

describe('publication file retrieval session', () => {
  it('fetches lazily, shares in-flight reads, and reuses verified bytes without exposing mutable cache entries', async () => {
    const net = mockNet(bundle);
    const view = await open(net.fetch);
    expect(net.calls.some((c) => c.url.includes('/files/'))).toBe(false);
    const [a, b] = await Promise.all([view.readFile('files/a.csv'), view.readFile('files/a.csv')]);
    expect(a).toEqual(bytes);
    a[0] = 0;
    expect(b).toEqual(bytes);
    expect(await view.readFile('files/a.csv')).toEqual(bytes);
    expect(net.calls.filter((c) => c.url === fileUrl('files/a.csv'))).toHaveLength(1);
    await view.readFile('README.md');
    expect(net.calls.filter((c) => c.url === fileUrl('README.md'))).toHaveLength(1);
  });

  it('opens mirrors only when needed and verifies their bytes against the same publication', async () => {
    const mirror = 'https://mirror.test/archive.json';
    const net = mockNet(bundle, { [fileUrl('files/a.csv')]: () => new Response('tampered') });
    const calls: string[] = [];
    const view = await open(
      async (url, init) => {
        calls.push(url);
        if (url === mirror) return Response.json({ schema: 'sci-archive/0.1', entry_url: 'https://mirror.test/p/{id}/{+path}' });
        if (url.startsWith('https://mirror.test/p/')) {
          const path = url.split(`/p/${bundle.id}/`)[1] ?? '';
          const data =
            path === 'manifest.json' ? bundle.manifest : path === 'manifest.json.sig' ? bundle.signature : bundle.files.get(path);
          return data ? new Response(data.slice()) : new Response(null, { status: 404 });
        }
        return net.fetch(url, init);
      },
      [DESCRIPTOR, mirror],
    );
    expect(calls).not.toContain(mirror);
    expect(await view.readFile('files/a.csv')).toEqual(bytes);
    expect(calls).toContain(mirror);
    expect(view.files?.state('files/a.csv')).toBe('verified');
  });

  it('remembers failed files and blocked ZIP requests across files, with an explicit retry', async () => {
    let available = false;
    const net = mockNet(bundle, {
      [DESCRIPTOR]: descriptor,
      [fileUrl('files/a.csv')]: () => (available ? new Response(bytes.slice()) : new Response(null, { status: 404 })),
      [fileUrl('files/b.csv')]: () => new Response(null, { status: 404 }),
      [zipUrl]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const view = await open(net.fetch);
    await expect(view.readFile('files/a.csv')).rejects.toThrow();
    const count = net.calls.length;
    await expect(view.readFile('files/a.csv')).rejects.toThrow();
    expect(net.calls).toHaveLength(count);
    await expect(view.readFile('files/b.csv')).rejects.toThrow();
    expect(net.calls.filter((c) => c.url === zipUrl)).toHaveLength(1);
    expect(await view.files?.bundleUrls()).toEqual([zipUrl]);
    available = true;
    view.files?.retry('files/a.csv');
    expect(await view.readFile('files/a.csv')).toEqual(bytes);
  });

  it('never caches a tampered file as verified', async () => {
    const net = mockNet(bundle, { [fileUrl('files/a.csv')]: () => new Response(new Uint8Array(bytes.length)) });
    const view = await open(net.fetch);
    await expect(view.readFile('files/a.csv')).rejects.toThrow();
    expect(view.files?.state('files/a.csv')).toBe('failed');
  });

  it('extracts and verifies a file through ZIP ranges without requesting the whole ZIP', async () => {
    const net = mockNet(bundle, {
      [DESCRIPTOR]: descriptor,
      [fileUrl('files/a.csv')]: () => new Response(null, { status: 404 }),
    });
    const ranges: string[] = [];
    const view = await open(async (url, init) => {
      if (url !== zipUrl) return net.fetch(url, init);
      const range = new Headers(init?.headers).get('range');
      expect(range).not.toBeNull();
      ranges.push(range ?? '');
      const suffix = /^bytes=-(\d+)$/.exec(range ?? '');
      const span = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
      const start = suffix ? bundle.zip.length - Number(suffix[1]) : Number(span?.[1]);
      const end = suffix ? bundle.zip.length - 1 : Number(span?.[2]);
      return new Response(bundle.zip.slice(start, end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/${bundle.zip.length}` },
      });
    });
    expect(await view.readFile('files/a.csv')).toEqual(bytes);
    expect(ranges.length).toBeGreaterThan(1);
    expect(ranges).not.toContain(`bytes=0-${bundle.zip.length - 1}`);
    const count = ranges.length;
    expect(await view.readFile('files/a.csv')).toEqual(bytes);
    expect(ranges).toHaveLength(count);
  });

  for (const status of [200, 206]) {
    it(`cancels a ZIP response without readable range support (HTTP ${status})`, async () => {
      let cancelled = false;
      const net = mockNet(bundle, {
        [DESCRIPTOR]: descriptor,
        [fileUrl('files/a.csv')]: () => new Response(null, { status: 404 }),
        [zipUrl]: () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelled = true;
              },
            }),
            { status },
          ),
      });
      const view = await open(net.fetch);
      await expect(view.readFile('files/a.csv')).rejects.toThrow();
      expect(cancelled).toBe(true);
      expect(net.calls.filter((c) => c.url === zipUrl)).toHaveLength(1);
    });
  }
});
