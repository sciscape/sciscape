/**
 * Network retrieval for readers and backends (§8), built on an injectable `fetch`.
 *
 * Backends inject a `fetch` that enforces their outbound address policy (no private, loopback,
 * link-local, or metadata destinations; DNS-rebinding protection); tests inject mocks.
 * Every byte obtained here is verified before it is returned.
 */
import { type Budget } from './budget.ts';
import { type VerifiedBundle } from './bundle.ts';
import { type Account, type Claim, type Revocation } from './claims.ts';
import { type ArchiveDescriptor, type IndexDescriptor } from './descriptors.ts';
import { type CheckResult, type SciIssue } from './errors.ts';
import { type Manifest } from './manifest.ts';
import { type Metadata } from './metadata.ts';
import { type ByteSource } from './source.ts';
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface RetrievalOptions {
    /** `fetch` implementation (default `globalThis.fetch`). Inject to enforce outbound policy or mock. */
    readonly fetch?: FetchLike;
    readonly budget?: Partial<Budget>;
    readonly signal?: AbortSignal;
    /** Redirect mode for claim retrieval (default `manual`: redirects are not followed). */
    readonly claimRedirect?: RequestRedirect;
}
export declare function fetchArchiveDescriptor(url: string, opts?: RetrievalOptions): Promise<ArchiveDescriptor>;
export declare function fetchIndexDescriptor(url: string, opts?: RetrievalOptions): Promise<IndexDescriptor>;
/** §8.1.1 publication lookup; `404` and `{"descriptors":[]}` both yield `[]`. */
export declare function lookupPublicationSources(index: IndexDescriptor, id: string, opts?: RetrievalOptions): Promise<readonly string[]>;
/**
 * §8.1.2: fetch and verify a key revocation from an index. Returns null on `404` (which does not
 * prove the key was never revoked).
 */
export declare function fetchRevocation(index: IndexDescriptor, x: string, opts?: RetrievalOptions): Promise<{
    revocation: Revocation;
    record: Uint8Array;
    signature: Uint8Array;
} | null>;
/** §8.1.3: fetch retained timestamp proofs (unverified bytes) or null on `404`. Verify with `verifyTimestampFile`. */
export declare function fetchPublicationTimestamps(index: IndexDescriptor, id: string, opts?: RetrievalOptions): Promise<Uint8Array | null>;
export interface AssociationCheckOptions extends RetrievalOptions {
    readonly now?: Date;
    readonly knownRevocation?: boolean;
}
/**
 * §6.6: retrieve the claim from the account method's hosting location(s) and run every check.
 * Missing or unreachable claims are `incomplete` (unverified), never proof of anything.
 */
export declare function checkKeyAssociation(account: Account, x: string, opts?: AssociationCheckOptions): Promise<Claim>;
/**
 * A {@link ByteSource} over a `bundle_url` using single-range requests (§8.2). If the server
 * ignores ranges or hides `Content-Range`, falls back to one bounded full download.
 */
export declare function httpRangeSource(url: string, opts?: RetrievalOptions & {
    readonly expectedSize?: number;
}): Promise<ByteSource>;
export interface RetrievalAttempt {
    readonly descriptor: string;
    readonly route?: 'entry' | 'bundle';
    readonly outcome: 'invalid' | 'unsupported' | 'incomplete';
    readonly issue: SciIssue;
}
export interface MetadataView {
    readonly metadata: Metadata;
    readonly metadataBytes: Uint8Array;
    readonly readme: string;
    readonly license?: string;
}
export interface RemotePublication {
    readonly id: string;
    readonly digest: string;
    readonly manifest: Manifest;
    readonly signature: Uint8Array;
    readonly descriptorUrl: string;
    readonly descriptor: ArchiveDescriptor;
    /** Route used to obtain the manifest. */
    readonly route: 'entry' | 'bundle';
    /** Sources that were tried and failed before this one. */
    readonly attempts: readonly RetrievalAttempt[];
    /** Fetch one listed file and complete §6.2 before returning its bytes. */
    readFile(path: string): Promise<Uint8Array>;
    /** §6.3: fetch and verify sci.json, README.md, and any LICENSE. */
    readMetadata(): Promise<MetadataView>;
    /** §6.4: verify the complete bundle (ZIP via `bundle_url`, else loose files). */
    verifyComplete(options?: {
        readonly retain?: (path: string) => boolean;
    }): Promise<VerifiedBundle>;
    /** Fetch the optional `manifest.json.sig.tsr` sidecar via `entry_url`; null if absent. Verify with `verifyTimestampFile`. */
    fetchTimestampSidecar(): Promise<Uint8Array | null>;
}
/**
 * Open a publication from archive descriptor URLs (§8.2) and an expected ID: fetch and validate
 * each descriptor, retrieve manifest + signature via `entry_url` or ZIP ranges on `bundle_url`,
 * and complete §6.1. Sources serving bytes that do not match the ID are skipped. If bytes matching
 * the ID fail the manifest checks, the publication itself is `invalid` (or `unsupported`).
 */
export declare function openPublication(descriptorUrls: readonly string[], expectedId: string, opts?: RetrievalOptions): Promise<RemotePublication>;
/** Outcome-returning wrapper for {@link openPublication}. */
export declare function tryOpenPublication(descriptorUrls: readonly string[], expectedId: string, opts?: RetrievalOptions): Promise<CheckResult<RemotePublication>>;
//# sourceMappingURL=retrieval.d.ts.map