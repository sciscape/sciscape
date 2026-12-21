/**
 * Verified publication views over the SCI library: remote (archive descriptors, files fetched
 * directly from external hosts) and local (a ZIP chosen by the user, no network).
 */
import {
  blobSource,
  checkTextFile,
  type FetchLike,
  type Manifest,
  type Metadata,
  openPublication,
  parseMetadata,
  type RemotePublication,
  type SciIssue,
  toIssue,
  type VerifiedBundle,
  verifyZipBundle,
} from '@sci/core';
import { FileRetrieval } from './retrieval.ts';

export interface VerifiedView {
  readonly source: 'local' | 'remote';
  /** Bare digest. */
  readonly id: string;
  readonly manifest: Manifest;
  readonly signature: Uint8Array;
  readonly metadata: Metadata;
  readonly readme: string;
  readonly license?: string;
  /** Read one listed file; bytes are verified (SCI protocol §6.2) before they are returned. */
  readFile(path: string): Promise<Uint8Array>;
  /** Complete bundle checks (SCI protocol §6.4) passed. */
  complete: boolean;
  readonly remote?: RemotePublication;
  readonly bundle?: VerifiedBundle;
  readonly files?: FileRetrieval;
}

/** Wrap `fetch` with the reader's network policy: HTTPS (or same origin) only, no credentials, no referrer. */
export function readerFetch(base: FetchLike = (input, init) => fetch(input, init), origin = globalThis.location?.origin ?? ''): FetchLike {
  return (input, init = {}) => {
    let url: URL;
    try {
      url = new URL(input, origin || undefined);
    } catch {
      return Promise.reject(new TypeError('Invalid URL'));
    }
    if (url.protocol !== 'https:' && url.origin !== origin) {
      return Promise.reject(new TypeError('The reader only fetches HTTPS sources'));
    }
    return base(url.href, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer', mode: 'cors' });
  };
}

/** Verify a local ZIP completely (SCI protocol §6.4) without any network request. */
export async function verifyLocalZip(file: Blob, expectedId?: string): Promise<VerifiedView> {
  const bundle = await verifyZipBundle(blobSource(file), {
    ...(expectedId ? { expectedId } : {}),
    retain: () => true,
  });
  const manifest = bundle.manifest;
  return {
    source: 'local',
    id: manifest.digest,
    manifest,
    signature: bundle.signature,
    metadata: bundle.metadata,
    readme: bundle.readme,
    ...(bundle.license !== undefined ? { license: bundle.license } : {}),
    complete: true,
    bundle,
    readFile: async (path: string) => {
      const bytes = bundle.files.get(path);
      if (!bytes) throw new Error(`File not available: ${path}`);
      return bytes;
    },
  };
}

export type FailureReason = 'fetch_failed' | 'not_found' | 'http_error' | 'invalid_content' | 'unsupported' | 'incomplete';

export interface SourceFailure {
  readonly descriptor: string;
  readonly reason: FailureReason;
  readonly issue: SciIssue;
}

export function failureReason(issue: SciIssue): FailureReason {
  if (issue.outcome === 'invalid') return 'invalid_content';
  if (issue.outcome === 'unsupported') return 'unsupported';
  if (issue.code === 'transport.fetch_failed') return 'fetch_failed';
  if (issue.code === 'transport.status') return issue.observed === '404' ? 'not_found' : 'http_error';
  return 'incomplete';
}

export type RemoteOutcome =
  | { kind: 'opened'; publication: RemotePublication; files: FileRetrieval; failures: SourceFailure[] }
  /** Bytes matching the ID failed manifest checks: the publication itself is invalid/unsupported. */
  | { kind: 'definitive'; issue: SciIssue; failures: SourceFailure[] }
  | { kind: 'failed'; failures: SourceFailure[]; bundleUrls: string[] };

/**
 * Try descriptors one at a time so each source's failure can be reported separately.
 * Sources serving bytes for a different ID are skipped by the library.
 */
export async function openRemote(descriptors: readonly string[], id: string, fetchFn: FetchLike): Promise<RemoteOutcome> {
  const failures: SourceFailure[] = [];
  const files = new FileRetrieval(id, descriptors, fetchFn);
  for (const descriptor of descriptors) {
    try {
      const publication = await openPublication([descriptor], id, { fetch: files.fetch });
      files.add(publication);
      return { kind: 'opened', publication, files, failures };
    } catch (error) {
      const issue = toIssue(error);
      if (issue.code !== 'retrieval.no_verified_source') {
        return { kind: 'definitive', issue, failures };
      }
      const attempt = attemptIssue(issue);
      failures.push({ descriptor, reason: failureReason(attempt), issue: attempt });
    }
  }
  return { kind: 'failed', failures, bundleUrls: [...files.rangeFallbackUrls] };
}

/** The library summarizes per-source attempts in its message; recover the first attempt's code. */
function attemptIssue(summary: SciIssue): SciIssue {
  const code = /\(\d+ attempts?: ([a-z_.]+)/.exec(summary.message)?.[1];
  if (!code) return summary;
  const outcome = code.startsWith('transport.') || code.startsWith('budget.') ? 'incomplete' : 'invalid';
  return { ...summary, code, outcome };
}

export async function remoteView(publication: RemotePublication, files?: FileRetrieval): Promise<VerifiedView> {
  const readFile = (path: string) => (files ? files.readFile(path) : publication.readFile(path));
  const metadata = parseMetadata(await readFile('sci.json'), publication.manifest.files);
  const readme = checkTextFile(await readFile('README.md'), 'README.md');
  const license = publication.manifest.files.has('LICENSE') ? checkTextFile(await readFile('LICENSE'), 'LICENSE') : undefined;
  return {
    source: 'remote',
    id: publication.digest,
    manifest: publication.manifest,
    signature: publication.signature,
    metadata,
    readme,
    ...(license !== undefined ? { license } : {}),
    complete: false,
    remote: publication,
    ...(files ? { files } : {}),
    readFile,
  };
}
