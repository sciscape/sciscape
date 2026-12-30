/** Per-publication browser retrieval session. Protocol verification stays in @sci/core. */
import { type FetchLike, openPublication, type RemotePublication, routes } from '@sci/core';

export type FileState = 'unchecked' | 'fetching' | 'verified' | 'failed';
const CACHE_BYTES = 32 * 1024 * 1024;

export class FileRetrieval {
  private readonly cache = new Map<string, Uint8Array>();
  private cachedBytes = 0;
  private readonly pending = new Map<string, Promise<Uint8Array>>();
  private readonly failures = new Map<string, unknown>();
  private readonly sources = new Map<string, Promise<RemotePublication>>();
  private readonly listeners = new Set<(path: string) => void>();
  private readonly failedRequests = new Map<string, unknown>();
  private readonly failedStatuses = new Map<string, number>();
  readonly rangeFallbackUrls = new Set<string>();
  readonly fetch: FetchLike;

  constructor(
    readonly id: string,
    private readonly descriptors: readonly string[],
    base: FetchLike,
  ) {
    this.fetch = async (url, init) => {
      if (this.failedRequests.has(url)) throw this.failedRequests.get(url);
      const status = this.failedStatuses.get(url);
      if (status !== undefined) return new Response(null, { status });
      try {
        const response = await base(url, init);
        // Never silently download a whole ZIP when a host ignores Range or hides Content-Range.
        if (new Headers(init?.headers).has('range') && (response.status !== 206 || !response.headers.has('content-range'))) {
          if ([200, 206, 416, 501].includes(response.status) && new URL(url).protocol === 'https:') this.rangeFallbackUrls.add(url);
          await response.body?.cancel();
          throw new Error('This host does not provide readable ZIP ranges. Download the ZIP and open it locally.');
        }
        if (!response.ok) {
          await response.body?.cancel();
          this.failedStatuses.set(url, response.status);
          return new Response(null, { status: response.status });
        }
        return response;
      } catch (error) {
        this.failedRequests.set(url, error);
        throw error;
      }
    };
  }

  add(publication: RemotePublication): void {
    this.sources.set(publication.descriptorUrl, Promise.resolve(publication));
  }

  private source(descriptor: string): Promise<RemotePublication> {
    let source = this.sources.get(descriptor);
    if (!source) {
      source = openPublication([descriptor], this.id, { fetch: this.fetch });
      this.sources.set(descriptor, source);
    }
    return source;
  }

  state(path: string): FileState {
    if (this.cache.has(path)) return 'verified';
    if (this.pending.has(path)) return 'fetching';
    return this.failures.has(path) ? 'failed' : 'unchecked';
  }

  subscribe(listener: (path: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(path: string): void {
    for (const listener of this.listeners) listener(path);
  }

  /** Failed requests are retried only after an explicit user action. Verified bytes remain cached. */
  retry(path: string): void {
    this.failedRequests.clear();
    this.failedStatuses.clear();
    // Reopen failed sources (and ZIP handles) without discarding verified file bytes.
    this.sources.clear();
    this.failures.delete(path);
    this.changed(path);
  }

  readFile(path: string): Promise<Uint8Array> {
    const cached = this.cache.get(path);
    if (cached) {
      this.cache.delete(path);
      this.cache.set(path, cached);
      return Promise.resolve(cached.slice());
    }
    const pending = this.pending.get(path);
    if (pending) return pending.then((bytes) => bytes.slice());
    if (this.failures.has(path)) return Promise.reject(this.failures.get(path));
    const work = this.retrieve(path).then(
      (bytes) => {
        this.pending.delete(path);
        if (bytes.length <= CACHE_BYTES) {
          while (this.cachedBytes + bytes.length > CACHE_BYTES) {
            const oldest = this.cache.entries().next().value;
            if (!oldest) break;
            this.cache.delete(oldest[0]);
            this.cachedBytes -= oldest[1].length;
            this.changed(oldest[0]);
          }
          this.cache.set(path, bytes);
          this.cachedBytes += bytes.length;
        }
        this.changed(path);
        return bytes;
      },
      (error: unknown) => {
        this.pending.delete(path);
        this.failures.set(path, error);
        this.changed(path);
        throw error;
      },
    );
    this.pending.set(path, work);
    this.changed(path);
    return work.then((bytes) => bytes.slice());
  }

  private async retrieve(path: string): Promise<Uint8Array> {
    let lastError: unknown = new Error('No archive returned verified bytes.');
    // Start with sources whose manifest has already been verified, then open mirrors lazily.
    for (const descriptor of new Set([...this.sources.keys(), ...this.descriptors])) {
      try {
        return await (await this.source(descriptor)).readFile(path);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  /** Direct links are fallback transport only; their downloads have not been verified by this reader. */
  async bundleUrls(): Promise<string[]> {
    const urls = new Set<string>();
    for (const source of this.sources.values()) {
      try {
        const publication = await source;
        const url = routes.bundle(publication.descriptor, this.id);
        if (url && new URL(url).protocol === 'https:') urls.add(url);
      } catch {
        // No trusted descriptor was opened for this source.
      }
    }
    return [...urls];
  }
}
