/** A JSON number with its exact source token. */
export declare class JsonNumber {
    readonly raw: string;
    readonly value: number;
    constructor(raw: string);
    /** True if the token is a plain nonnegative decimal integer without leading zeros. */
    isCanonicalNonnegativeInteger(): boolean;
}
export type JsonObject = Map<string, JsonValue>;
export type JsonValue = null | boolean | string | JsonNumber | JsonValue[] | JsonObject;
export interface JsonParseOptions {
    /** Maximum nesting depth; exceeding it is a local limit (`incomplete`). Default 128. */
    readonly maxDepth?: number;
    /** Requirement label for error records. Default `§7`. */
    readonly requirement?: string;
    /** Path label for error records (e.g. the file name). */
    readonly path?: string;
}
/** Parse JSON bytes under SCI §7. Throws {@link SciError} on failure. */
export declare function parseJsonBytes(bytes: Uint8Array, options?: JsonParseOptions): JsonValue;
/** Parse already-decoded JSON text under SCI §7 rules (except the BOM byte check). */
export declare function parseJsonText(text: string, options?: JsonParseOptions): JsonValue;
/** Type guards and helpers for working with parsed values. */
export declare function isObject(v: JsonValue | undefined): v is JsonObject;
export declare function isArray(v: JsonValue | undefined): v is JsonValue[];
/** Convert a parsed value to plain JavaScript values (numbers become `number`). */
export declare function toPlain(v: JsonValue): unknown;
//# sourceMappingURL=json.d.ts.map