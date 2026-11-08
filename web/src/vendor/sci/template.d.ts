export type TemplatePart = {
    readonly literal: string;
} | {
    readonly expression: string;
    readonly name: string;
    readonly reserved: boolean;
};
/** Parse a template into literal and expression parts. Throws `invalid` for malformed templates. */
export declare function parseTemplate(template: string, requirement?: string, path?: string): TemplatePart[];
/** Expand a parsed template with string variables (RFC 6570 levels 1–2 for single variables). */
export declare function expandParts(parts: readonly TemplatePart[], vars: Readonly<Record<string, string>>): string;
/** Parse, restrict to `allowed` expressions, and expand a template. */
export declare function expandTemplate(template: string, vars: Readonly<Record<string, string>>, allowed?: readonly string[]): string;
/**
 * Validate a descriptor URL template: well-formed, only `allowed` expressions, all `required`
 * expressions present, and an absolute HTTP(S) URL after expansion (§8).
 */
export declare function checkUrlTemplate(template: string, allowed: readonly string[], required: readonly string[], requirement: string, path: string): TemplatePart[];
//# sourceMappingURL=template.d.ts.map