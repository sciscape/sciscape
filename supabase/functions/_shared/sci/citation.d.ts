export type CitationTargetKind = 'sci' | 'doi' | 'url';
export interface ParsedCitationTarget {
    readonly kind: CitationTargetKind;
    readonly target: string;
    /** Bare digest for `sci`, decoded DOI name for `doi`, the URL for `url`. */
    readonly value: string;
    /** Equivalence key: two targets refer to the same work under §4.4 iff their keys are equal. */
    readonly key: string;
}
/** Validate an HTTP(S) URI under RFC 9110 §4.2 (RFC 3986 syntax, nonempty host, no userinfo). */
export declare function isHttpUri(value: string): boolean;
/** Validate an absolute URI (any scheme) under RFC 3986 §4.3, used for descriptor URLs. */
export declare function isAbsoluteHttpUrl(value: string): boolean;
/**
 * Parse a `doi:` URI. The encoded name must use RFC 3986 path characters (`?` and `#` must be
 * percent-encoded), decode to UTF-8, and have the form `10.<registrant>/<suffix>`.
 * Returns the decoded DOI name, or null.
 */
export declare function parseDoiUri(value: string): string | null;
/** Canonical DOI key: ASCII-lowercased decoded name, re-encoded with uppercase percent escapes. */
export declare function doiKey(name: string): string;
/** Parse a citation target under §4.4. Returns null if the target uses none of the exact forms. */
export declare function parseCitationTarget(target: string): ParsedCitationTarget | null;
/**
 * Derive the citation `target_key` used for indexing and lookup (Sciscape DESIGN, catalog citations):
 * SCI targets by ID, DOIs by DOI equivalence, URLs by exact string. Returns null for invalid targets.
 */
export declare function citationTargetKey(target: string): string | null;
//# sourceMappingURL=citation.d.ts.map