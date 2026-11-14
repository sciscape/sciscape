import type { Deps } from './env.ts';

export const EMBEDDING_MODEL = '@cf/baai/bge-small-en-v1.5';

export async function queryEmbedding(deps: Deps, text: string): Promise<number[] | undefined> {
  if (!deps.embed) return undefined;
  let timer: number | undefined;
  try {
    const result = await Promise.race([
      deps.embed(`Represent this sentence for searching relevant passages: ${text}`),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, 450);
      }),
    ]);
    const vector = (result as { data?: unknown[][] } | undefined)?.data?.[0];
    if (vector?.length === 384 && vector.every((x) => typeof x === 'number' && Number.isFinite(x)) && vector.some((x) => x !== 0))
      return vector as number[];
  } catch {
    // A failed embedding request leaves lexical search available.
  } finally {
    clearTimeout(timer);
  }
  return undefined;
}
