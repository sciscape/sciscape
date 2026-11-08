/**
 * RFC 9839 §4.3 Unicode Assignables, as a predicate over code points:
 *   %x9 / %xA / %xD / %x20-7E / %xA0-D7FF / %xE000-FDCF / %xFDF0-FFFD /
 *   %x10000-1FFFD / %x20000-2FFFD / ... / %x100000-10FFFD
 */
export declare function isUnicodeAssignable(cp: number): boolean;
export interface TextRule {
    /** Permit TAB, LF, and CR (abstract, citation reason, note, README.md, LICENSE). */
    readonly controls?: boolean;
    /** Require at least one permitted character other than SPACE/TAB/LF/CR. */
    readonly nonblank?: boolean;
    /** Maximum number of Unicode code points. */
    readonly maxCodePoints?: number;
    readonly path?: string;
    readonly requirement?: string;
}
/** Count code points in a well-formed JS string. */
export declare function codePointLength(s: string): number;
/** Validate decoded text against §4.2. Throws `invalid` issues. */
export declare function checkText(value: string, rule?: TextRule): void;
/** Validate a JSON value as a string field under §4.2. */
export declare function checkTextField(value: unknown, rule: TextRule): string;
/** Decode and validate README.md (nonblank) or LICENSE (may be blank) bytes. */
export declare function checkTextFile(bytes: Uint8Array, kind: 'README.md' | 'LICENSE'): string;
//# sourceMappingURL=text.d.ts.map