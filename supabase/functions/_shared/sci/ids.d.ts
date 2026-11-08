import { type JsonObject, type JsonValue } from './json.ts';
/** True for a bare digest: 64 lowercase hexadecimal characters (§8.1.1). */
export declare function isDigest(value: unknown): value is string;
/** True for a publication identifier `sha256:<digest>` (§2). */
export declare function isPublicationId(value: unknown): value is string;
export type IdForm = 'digest' | 'id' | 'sci';
/**
 * Parse a publication reference in any of its protocol spellings and return the bare digest:
 * `<digest>` (§8.1.1), `sha256:<digest>` (§2), or `sci:sha256:<digest>` (§4.4).
 * Returns null if the input is not exactly one of these forms.
 */
export declare function parsePublicationRef(value: string, accept?: readonly IdForm[]): string | null;
export declare function digestToId(digest: string): string;
/** Schema strings this implementation supports. */
export declare const SCHEMAS: {
    readonly publication: "sci-publication/0.1";
    readonly claim: "sci-key-claim/0.1";
    readonly revocation: "sci-key-revocation/0.1";
    readonly index: "sci-index/0.1";
    readonly archive: "sci-archive/0.1";
};
/**
 * Check that a parsed record is an object whose `schema` is `expected` (§5.1, §6).
 * A known schema in the wrong slot is `invalid`; an unknown schema string is `unsupported`.
 */
export declare function checkRecordSchema(value: JsonValue, expected: string, requirement: string, path?: string): JsonObject;
/** Ensure an object has exactly the required fields plus any of the optional ones. */
export declare function checkFields(obj: JsonObject, required: readonly string[], optional: readonly string[], requirement: string, path?: string): void;
//# sourceMappingURL=ids.d.ts.map