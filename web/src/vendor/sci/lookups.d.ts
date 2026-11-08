export interface TimestampLookupResult {
    /** True if the index returned retained proofs. */
    readonly proofsRetained: boolean;
    /** A 404 never proves that no timestamp exists. */
    readonly timestampExistence: 'unknown' | 'proofs_returned';
    /** Complete DER values in the body (not yet verified). */
    readonly proofs: number;
    /** Returned proofs are untrusted until verified under §6.8. */
    readonly readersMustVerify: true;
    readonly body?: Uint8Array;
}
/** Interpret a §8.1.3 timestamp lookup response. Other statuses are `incomplete`. */
export declare function interpretTimestampLookup(status: number, body: Uint8Array): TimestampLookupResult;
export interface RevocationLookupResult {
    /** `found`: bytes returned (verify under §6.7); `unknown`: 404, which proves nothing. */
    readonly status: 'found' | 'unknown';
    readonly body?: Uint8Array;
}
/** Interpret a §8.1.2 revocation lookup response. */
export declare function interpretRevocationLookup(status: number, body: Uint8Array): RevocationLookupResult;
//# sourceMappingURL=lookups.d.ts.map