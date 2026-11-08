/** SCI §3 manifest and §6.1 manifest checks. */
import { type Budget } from './budget.ts';
import { type PublicJwk } from './ed25519.ts';
import { SCHEMAS } from './ids.ts';
export interface ManifestEntry {
    readonly sha256: string;
    readonly bytes: number;
}
export interface Manifest {
    /** Publication identifier `sha256:<digest>`. */
    readonly id: string;
    /** Bare digest (§8.1.1). */
    readonly digest: string;
    readonly schema: typeof SCHEMAS.publication;
    readonly publicKey: PublicJwk;
    readonly publicKeyBytes: Uint8Array;
    /** Listed files in manifest order. */
    readonly files: ReadonlyMap<string, ManifestEntry>;
    /** Exact manifest bytes (hashes and signatures are always checked against these). */
    readonly bytes: Uint8Array;
}
export interface ManifestOptions {
    /** Expected publication ID in any protocol spelling (`sha256:<hex>`, bare digest, or `sci:sha256:`). */
    readonly expectedId?: string | undefined;
    readonly budget?: Partial<Budget> | undefined;
}
/** Compute the publication identifier `sha256:<hex>` of exact manifest bytes (§2). */
export declare function publicationIdOf(manifestBytes: Uint8Array): string;
/**
 * Parse and validate manifest bytes (§3, §3.1, §7) and check the expected ID. Does not verify the
 * signature; use {@link verifyManifest} for the complete §6.1 checks.
 */
export declare function parseManifest(bytes: Uint8Array, options?: ManifestOptions): Manifest;
/** Complete §6.1 manifest checks, including the signature in `manifest.json.sig`. */
export declare function verifyManifest(manifestBytes: Uint8Array, signature: Uint8Array, options?: ManifestOptions): Manifest;
/** §6.2 file checks for bytes already retrieved. */
export declare function verifyFileBytes(manifest: Manifest, path: string, data: Uint8Array): void;
/** §2.1 ZIP size formula: `22 + Σ(file_bytes + 76 + 2·path_bytes)` over every ZIP entry. */
export declare function zipSizeOf(manifestBytesLength: number, signatureLength: number, files: ReadonlyMap<string, ManifestEntry>): number;
//# sourceMappingURL=manifest.d.ts.map