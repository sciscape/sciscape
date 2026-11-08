import { type Instant } from './time.ts';
export interface Tlv {
    /** Identifier class: 0 universal, 1 application, 2 context-specific, 3 private. */
    readonly cls: number;
    readonly constructed: boolean;
    readonly tag: number;
    /** Offset of the identifier octet within the original buffer. */
    readonly start: number;
    /** Offset one past the last content octet. */
    readonly end: number;
    /** Full encoding (identifier + length + content). */
    readonly bytes: Uint8Array;
    /** Content octets. */
    readonly content: Uint8Array;
}
/**
 * §6.8 framing: return the end offset of a complete DER value at `offset`, or null if the
 * remaining bytes do not begin with a complete, minimally encoded, definite-length value.
 * Never throws and never scans ahead.
 */
export declare function frameDer(data: Uint8Array, offset: number): number | null;
/** Parse one TLV at `offset` within `data`, throwing `invalid` on malformed encodings. */
export declare function readTlv(data: Uint8Array, offset: number, limit?: number): Tlv;
/** Parse a buffer that must contain exactly one TLV. */
export declare function parseDer(data: Uint8Array): Tlv;
/** Children of a constructed TLV (content must be exactly a sequence of TLVs). */
export declare function children(t: Tlv): Tlv[];
export declare const UNIVERSAL: {
    readonly BOOLEAN: 1;
    readonly INTEGER: 2;
    readonly BIT_STRING: 3;
    readonly OCTET_STRING: 4;
    readonly NULL: 5;
    readonly OID: 6;
    readonly UTF8String: 12;
    readonly SEQUENCE: 16;
    readonly SET: 17;
    readonly PrintableString: 19;
    readonly TeletexString: 20;
    readonly IA5String: 22;
    readonly UTCTime: 23;
    readonly GeneralizedTime: 24;
    readonly UniversalString: 28;
    readonly BMPString: 30;
};
declare const matched: unique symbol;
/** A TLV that matched a tag test (nominal, so a failed test does not narrow to `never`). */
export type MatchedTlv = Tlv & {
    readonly [matched]: true;
};
export declare function isUniversal(t: Tlv | undefined, tag: number): t is MatchedTlv;
export declare function isContext(t: Tlv | undefined, tag: number): t is MatchedTlv;
export declare function expectUniversal(t: Tlv | undefined, tag: number, what: string): Tlv;
export declare function sequence(t: Tlv | undefined, what: string): Tlv[];
export declare function setOf(t: Tlv | undefined, what: string): Tlv[];
/** Read an INTEGER's content octets, checking minimal encoding. */
export declare function integerBytes(t: Tlv | undefined, what?: string): Uint8Array;
/** Read a small nonnegative INTEGER (or implicitly tagged INTEGER content) as a number. */
export declare function smallInt(t: Tlv | undefined, what?: string, implicit?: boolean): number;
export declare function oid(t: Tlv | undefined, what?: string): string;
export declare function octetString(t: Tlv | undefined, what?: string): Uint8Array;
export declare function bitStringBytes(t: Tlv | undefined, what?: string): Uint8Array;
/** Bit string as a set of named-bit indexes (for keyUsage). */
export declare function bitStringBits(t: Tlv | undefined): Set<number>;
export declare function boolean(t: Tlv | undefined): boolean;
export interface DerTime {
    readonly instant: Instant;
    /** RFC 3339 UTC rendering, preserving any fractional seconds. */
    readonly text: string;
}
/** Read UTCTime or GeneralizedTime in DER form (UTC `Z`, seconds present). */
export declare function time(t: Tlv | undefined, what?: string): DerTime;
export declare function instantLE(a: Instant, b: Instant): boolean;
export declare function instantLT(a: Instant, b: Instant): boolean;
/** AlgorithmIdentifier. */
export interface AlgorithmId {
    readonly oid: string;
    /** DER of parameters, if present. */
    readonly params?: Tlv;
}
export declare function algorithmId(t: Tlv | undefined, what?: string): AlgorithmId;
/** Decode an X.520 directory string value. */
export declare function directoryString(t: Tlv): string;
/** Render a Name (RDNSequence) in an RFC 4514-like string (most specific RDN first). */
export declare function renderName(nameDer: Uint8Array): string;
export {};
//# sourceMappingURL=der.d.ts.map