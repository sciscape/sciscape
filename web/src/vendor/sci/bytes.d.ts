export declare function toHex(bytes: Uint8Array): string;
/** Decode lowercase or uppercase hex. Returns null for malformed input. */
export declare function fromHex(text: string): Uint8Array | null;
export declare function equalBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function concatBytes(...parts: readonly Uint8Array[]): Uint8Array;
export declare function asciiBytes(text: string): Uint8Array;
export declare function utf8Encode(text: string): Uint8Array;
/**
 * Strict UTF-8 decoding: rejects malformed sequences, overlong forms, surrogates, and
 * values above U+10FFFF. A leading U+FEFF is preserved (not stripped).
 */
export declare function utf8DecodeStrict(bytes: Uint8Array, requirement: string, path?: string): string;
/**
 * Strict unpadded base64url decoding (RFC 4648 §5, RFC 7515 Appendix C).
 * Returns null for any noncanonical spelling: padding, other alphabets, or nonzero pad bits.
 */
export declare function base64UrlDecodeStrict(text: string): Uint8Array | null;
export declare function base64UrlEncode(bytes: Uint8Array): string;
/** Standard base64 decoding (used for PEM bodies). */
export declare function base64DecodeStandard(text: string): Uint8Array;
/** Read a little-endian unsigned 16-bit integer. Caller must check bounds. */
export declare function u16le(b: Uint8Array, o: number): number;
/** Read a little-endian unsigned 32-bit integer. Caller must check bounds. */
export declare function u32le(b: Uint8Array, o: number): number;
//# sourceMappingURL=bytes.d.ts.map