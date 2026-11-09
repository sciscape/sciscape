/** Random-access byte sources so large bundles can be verified with bounded memory. */
export interface ByteSource {
    /** Total size in bytes. */
    readonly size: number;
    /** Read exactly `length` bytes at `offset`. Implementations must reject short reads. */
    read(offset: number, length: number): Promise<Uint8Array>;
}
/** A source over bytes already in memory. */
export declare function bytesSource(bytes: Uint8Array): ByteSource;
/** A source over a Web `Blob`/`File` (e.g. a local ZIP chosen in the browser). */
export declare function blobSource(blob: Blob): ByteSource;
/** Read an entire source (caller must have checked the size against a budget). */
export declare function readAll(source: ByteSource): Promise<Uint8Array>;
/** Cache at most two 4 MiB blocks for a sequential full verification pass.
 * The verifier still sees every byte, including ZIP headers and directory data.
 * Single-file readers should use the underlying source without this read-ahead.
 */
export declare function verificationSource(source: ByteSource): ByteSource;
//# sourceMappingURL=source.d.ts.map