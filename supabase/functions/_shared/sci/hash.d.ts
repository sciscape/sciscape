export declare function sha256(data: Uint8Array): Uint8Array;
export declare function sha256Hex(data: Uint8Array): string;
export declare function sha1(data: Uint8Array): Uint8Array;
export declare function sha384(data: Uint8Array): Uint8Array;
export declare function sha512(data: Uint8Array): Uint8Array;
/** Incremental hasher interface shared by SHA-256 and CRC-32 helpers. */
export interface IncrementalHash {
    update(chunk: Uint8Array): void;
    digest(): Uint8Array;
}
export declare function createSha256(): IncrementalHash;
/** Incremental CRC-32 (ISO-HDLC, as used by ZIP). */
export declare class Crc32 {
    #private;
    update(chunk: Uint8Array): void;
    value(): number;
}
export declare function crc32(data: Uint8Array): number;
//# sourceMappingURL=hash.d.ts.map