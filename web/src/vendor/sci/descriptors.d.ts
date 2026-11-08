/** SCI §8.1 index descriptor, §8.2 archive descriptor, §8.1.4 submission, and lookup responses. */
import { type Budget } from './budget.ts';
import { type Account } from './claims.ts';
import { SCHEMAS } from './ids.ts';
import { type JsonObject, type JsonValue } from './json.ts';
export interface IndexDescriptor {
    readonly schema: typeof SCHEMAS.index;
    readonly publication_lookup_url: string;
    readonly revocation_lookup_url: string;
    readonly timestamp_lookup_url: string;
    readonly submit_url?: string;
    readonly policy_url?: string;
    readonly docs_url?: string;
    /** All fields as parsed, including extensions. */
    readonly fields: JsonObject;
}
export interface ArchiveDescriptor {
    readonly schema: typeof SCHEMAS.archive;
    readonly bundle_url?: string;
    readonly entry_url?: string;
    readonly blob_url?: string;
    readonly list_url?: string;
    readonly fields: JsonObject;
}
/** Validate an index descriptor (§8.1). Additional fields are permitted. */
export declare function validateIndexDescriptor(value: JsonValue): IndexDescriptor;
/**
 * Validate an archive descriptor (§8.2). At least one of `bundle_url` and `entry_url` is required,
 * since the archiver must serve the manifest and signature through one of them.
 */
export declare function validateArchiveDescriptor(value: JsonValue): ArchiveDescriptor;
export declare function parseIndexDescriptor(bytes: Uint8Array, budget?: Partial<Budget>): IndexDescriptor;
export declare function parseArchiveDescriptor(bytes: Uint8Array, budget?: Partial<Budget>): ArchiveDescriptor;
/** URL builders for descriptor routes. IDs are bare digests (§8.1.1). */
export declare const routes: {
    publicationLookup(d: IndexDescriptor, digest: string): string;
    revocationLookup(d: IndexDescriptor, x: string, file: "revocation.json" | "revocation.json.sig" | "revocation.json.sig.tsr"): string;
    timestampLookup(d: IndexDescriptor, digest: string): string;
    bundle(d: ArchiveDescriptor, digest: string): string | undefined;
    entry(d: ArchiveDescriptor, digest: string, path: string): string | undefined;
    blob(d: ArchiveDescriptor, sha256: string): string | undefined;
};
/** Descriptor discovery locations (§8.2.1). */
export declare const descriptorLocations: {
    index(domain: string): string;
    domain(domain: string): string;
    github(owner: string, repo: string): string;
    huggingface(repositoryUrl: string): string;
};
export interface SubmissionRequest {
    readonly id: string;
    readonly descriptors: readonly string[];
    readonly account?: Account;
}
export declare function validateSubmissionRequest(value: JsonValue): SubmissionRequest;
export declare function parseSubmissionRequest(bytes: Uint8Array, budget?: Partial<Budget>): SubmissionRequest;
export type SubmissionResponse = {
    readonly kind: 'success';
    readonly status: number;
    readonly id: string;
    readonly fields: JsonObject;
} | {
    readonly kind: 'error';
    readonly status: number;
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly fields: JsonObject;
};
/** True if a Content-Type header names `application/json` (parameters allowed). */
export declare function isJsonContentType(contentType: string | null | undefined): boolean;
/** Validate a §8.1.4 response for the requested digest. */
export declare function validateSubmissionResponse(status: number, contentType: string | null | undefined, body: Uint8Array, requestedId: string, budget?: Partial<Budget>): SubmissionResponse;
/** Interpret a publication lookup response (§8.1.1). `404` and an empty list both mean no sources. */
export declare function interpretPublicationLookup(status: number, body: Uint8Array, budget?: Partial<Budget>): {
    readonly sources: readonly string[];
};
//# sourceMappingURL=descriptors.d.ts.map