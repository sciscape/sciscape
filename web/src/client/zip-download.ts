/** Explicit whole-ZIP fallback for archives without browser-readable ranges. */
import type { FetchLike } from '@sci/core';
import { readerFetch } from './model.ts';

export const ZIP_DOWNLOAD_LIMIT = 32 * 1024 * 1024;

export async function downloadZip(url: string, fetch: FetchLike, limit = ZIP_DOWNLOAD_LIMIT): Promise<Blob> {
  const response = await readerFetch(fetch)(url, { signal: AbortSignal.timeout(30_000) });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('The archive did not return a complete ZIP. Download it directly and open it locally.');
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Error('This ZIP exceeds the browser download limit. Download it directly and open it locally.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('This ZIP exceeds the browser download limit. Download it directly and open it locally.');
      chunks.push(new Uint8Array(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks, { type: 'application/zip' });
}
