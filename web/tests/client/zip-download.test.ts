import { describe, expect, it } from 'vitest';
import { downloadZip } from '../../src/client/zip-download.ts';

describe('explicit ZIP download', () => {
  it('omits credentials and uses a whole-file request with a deadline', async () => {
    const file = await downloadZip('https://archive.test/paper.zip', async (_url, init) => {
      expect(init?.credentials).toBe('omit');
      expect(init?.referrerPolicy).toBe('no-referrer');
      expect(init?.signal).toBeDefined();
      expect(new Headers(init?.headers).has('range')).toBe(false);
      return new Response(new Uint8Array([1, 2, 3]));
    });
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it.each([new Headers(), new Headers({ 'content-length': '100' })])('bounds downloads with headers %j', async (headers) => {
    let cancelled = false;
    await expect(
      downloadZip(
        'https://archive.test/paper.zip',
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(100));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers },
          ),
        50,
      ),
    ).rejects.toThrow('exceeds');
    expect(cancelled).toBe(true);
  });

  it('refuses an HTTP source and a partial response', async () => {
    await expect(downloadZip('http://archive.test/paper.zip', async () => new Response())).rejects.toThrow('HTTPS');
    await expect(downloadZip('https://archive.test/paper.zip', async () => new Response('partial', { status: 206 }))).rejects.toThrow(
      'complete ZIP',
    );
  });
});
