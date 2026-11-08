/**
 * SCI §6.3 metadata checks, §6.4 complete bundle checks, and §2.1 baseline classification,
 * for ZIP bundles (streamed from a {@link ByteSource}) and loose files.
 */
import { type Budget } from './budget.ts';
import { type CheckResult } from './errors.ts';
import { type Manifest } from './manifest.ts';
import { type Metadata } from './metadata.ts';
import { type ByteSource } from './source.ts';
/** SHA-256 of the approved SCI baseline license 0.1 (§2.1). */
export declare const BASELINE_LICENSE_SHA256 = "8ccfd5fdaa93e5e71dc8812bf11e0a7198bd0a534fa64b8970fd2de58e6c2478";
export declare const APPROVED_LICENSE_SHA256: readonly string[];
/** §2.1 limits. */
export declare const BASELINE_LIMITS: Readonly<{
    zipBytes: 67108864;
    files: 1000;
    displayItems: 3;
    manifestBytes: 262144;
    metadataBytes: 65536;
    readmeBytes: 1048576;
}>;
export interface BaselineReport {
    readonly baseline: boolean;
    /** Names of the §2.1 requirements that are not met. */
    readonly unmet: readonly ('zip_bytes' | 'files' | 'display_items' | 'manifest_bytes' | 'metadata_bytes' | 'readme_bytes' | 'display_files' | 'license')[];
}
export declare function evaluateBaseline(input: {
    readonly zipBytes: number;
    readonly fileCount: number;
    readonly displayItems: number;
    readonly manifestBytes: number;
    readonly metadataBytes: number;
    readonly readmeBytes: number;
    readonly licenseSha256: string | undefined;
    /** Whether every display file meets the §2.1 display requirements. */
    readonly displayFilesOk: boolean;
}): BaselineReport;
export interface VerifiedBundle {
    readonly manifest: Manifest;
    readonly signature: Uint8Array;
    readonly metadata: Metadata;
    readonly metadataBytes: Uint8Array;
    readonly readme: string;
    readonly license?: string;
    readonly baseline: BaselineReport;
    /** Size of the canonical ZIP (§2.1 formula). */
    readonly zipBytes: number;
    /** SHA-256 of the canonical ZIP: the verified ZIP itself, or the one built from loose files. */
    readonly zipSha256?: string;
    /** Verified bytes retained at the caller's request (always includes sci.json, README.md, LICENSE). */
    readonly files: ReadonlyMap<string, Uint8Array>;
}
export interface BundleOptions {
    /** Expected publication ID (any protocol spelling). */
    readonly expectedId?: string | undefined;
    readonly budget?: Partial<Budget> | undefined;
    /** Retain verified bytes of these listed paths (default: none beyond metadata/text files). */
    readonly retain?: ((path: string) => boolean) | undefined;
    /** For loose input: also compute the canonical ZIP SHA-256 (default true). */
    readonly computeZipSha256?: boolean | undefined;
}
/**
 * Verify a complete ZIP bundle (§6.4 with §2.2), streaming entry data with incremental SHA-256
 * so memory stays bounded by the chunk size plus the retained metadata/text files.
 */
export declare function verifyZipBundle(input: ByteSource | Uint8Array, options?: BundleOptions): Promise<VerifiedBundle>;
/** Loose file input: exact bundle paths mapped to bytes or random-access sources. */
export type LooseFiles = ReadonlyMap<string, Uint8Array | ByteSource>;
/**
 * Verify a complete loose-file bundle (§6.4). The optional `manifest.json.sig.tsr` sidecar is
 * excluded from the inventory. Optionally computes the canonical ZIP SHA-256 (streamed).
 */
export declare function verifyLooseBundle(files: LooseFiles, options?: BundleOptions): Promise<VerifiedBundle>;
export interface ManifestScopeReport {
    readonly manifest: Manifest;
    readonly zipBytes: number;
    readonly withinBaselineZipLimit: boolean;
}
/** §6.1 manifest checks plus the §2.1 ZIP size calculation, without payload files. */
export declare function verifyManifestScope(manifestBytes: Uint8Array, signature: Uint8Array, options?: BundleOptions): ManifestScopeReport;
/** Outcome-returning wrappers. */
export declare function checkZipBundle(input: ByteSource | Uint8Array, options?: BundleOptions): Promise<CheckResult<VerifiedBundle>>;
export declare function checkLooseBundle(files: LooseFiles, options?: BundleOptions): Promise<CheckResult<VerifiedBundle>>;
//# sourceMappingURL=bundle.d.ts.map