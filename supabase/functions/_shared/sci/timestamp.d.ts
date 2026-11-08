/**
 * SCI §6.8 timestamp verification: RFC 3161 (as updated by RFC 5816) TimeStampResp values,
 * concatenated in a timestamp file and framed by DER tag/length without scanning ahead.
 */
import { type Budget } from './budget.ts';
import { type SciIssue } from './errors.ts';
export type RevocationPolicy = 'require_current_crl' | 'crl_if_available' | 'none';
export interface TimestampTrustOptions {
    /** Trust anchor certificates (DER bytes, or PEM text/bytes). An empty list trusts nothing. */
    readonly trustAnchors: readonly (Uint8Array | string)[];
    /** Additional intermediate certificates (DER or PEM). */
    readonly intermediates?: readonly (Uint8Array | string)[];
    /** CRLs (DER or PEM). */
    readonly crls?: readonly (Uint8Array | string)[];
    /** Verification time (default: now). */
    readonly verificationTime?: Date;
    /** Revocation checking policy (default `require_current_crl`). */
    readonly revocationPolicy?: RevocationPolicy;
    /** Maximum chain length including the anchor (default 6). */
    readonly maxChainLength?: number;
    readonly budget?: Partial<Budget>;
}
export type ProofResult = 'verified' | 'invalid' | 'untrusted' | 'incomplete';
export interface TimestampProof {
    readonly offset: number;
    readonly bytes: number;
    readonly result: ProofResult;
    /** RFC 3339 rendering of `genTime` (verified proofs only). */
    readonly genTime?: string;
    /** Total stated accuracy in seconds (seconds + millis/1e3 + micros/1e6), if stated. */
    readonly accuracySeconds?: number;
    /** Timestamp authority: signer certificate subject and SHA-256, plus TSTInfo `tsa` if present. */
    readonly tsa?: {
        readonly subject: string;
        readonly certificateSha256: string;
        readonly name?: string;
    };
    readonly serialNumber?: string;
    readonly policy?: string;
    readonly issue?: SciIssue;
}
export type TimestampOutcome = 'valid' | 'partial' | 'invalid' | 'untrusted' | 'incomplete';
export interface TimestampFileResult {
    /** `valid`: complete framing and every proof verified; `partial`: some proof verified. */
    readonly outcome: TimestampOutcome;
    readonly framing: 'complete' | 'malformed';
    readonly proofs: readonly TimestampProof[];
    /** Offset of the first malformed/incomplete tail, or the file length. */
    readonly stopOffset: number;
}
/**
 * Verify every complete DER value in a timestamp file (§6.8) against the exact signature bytes
 * (`manifest.json.sig` or `revocation.json.sig`). The caller must already have completed the
 * manifest (§6.1) or revocation (§6.7) checks for those bytes; see {@link verifyPublicationTimestamps}.
 */
export declare function verifyTimestampFile(file: Uint8Array, signatureBytes: Uint8Array, options: TimestampTrustOptions): Promise<TimestampFileResult>;
/** Count complete DER values in a timestamp file without verifying them (for lookup responses). */
export declare function frameTimestampFile(file: Uint8Array): {
    readonly values: number;
    readonly stopOffset: number;
    readonly framing: 'complete' | 'malformed';
};
/** Earliest verified genTime among proofs (useful for display), or undefined. */
export declare function earliestVerifiedTime(result: TimestampFileResult): string | undefined;
/** Options for {@link verifyPublicationTimestamps}. */
export interface PublicationTimestampOptions extends TimestampTrustOptions {
    /** Expected publication ID (any protocol spelling). */
    readonly expectedId?: string;
}
/**
 * §6.8 for a publication: complete the §6.1 manifest checks, then verify the timestamp file
 * against the exact `manifest.json.sig` bytes. A failed timestamp never invalidates the manifest.
 */
export declare function verifyPublicationTimestamps(manifestBytes: Uint8Array, signature: Uint8Array, file: Uint8Array, options: PublicationTimestampOptions): Promise<TimestampFileResult & {
    readonly publicationId: string;
}>;
/** §6.8 for a revocation: complete the §6.7 checks, then verify the timestamp file against `revocation.json.sig`. */
export declare function verifyRevocationTimestamps(record: Uint8Array, signature: Uint8Array, file: Uint8Array, options: TimestampTrustOptions & {
    readonly expectedPublicKeyX?: string;
}): Promise<TimestampFileResult & {
    readonly publicKeyX: string;
}>;
//# sourceMappingURL=timestamp.d.ts.map