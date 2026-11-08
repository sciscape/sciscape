/**
 * Domain-name checks for the SCI §5.2.2 domain method: lowercase ASCII DNS host names whose
 * internationalized labels are valid IDNA2008 A-labels (RFC 5890 §2.3.2.1).
 *
 * A-label validation: RFC 3492 Punycode decoding, round-trip re-encoding, RFC 5891 §5.4 label
 * rules, RFC 5892 derived properties (computed from the JavaScript engine's Unicode property
 * escapes, plus the RFC 5892 exception table), CONTEXTJ/CONTEXTO rules, and an approximation of
 * the RFC 5893 Bidi rule.
 *
 * Documented limitations (no bundled Unicode tables):
 * - Derived properties follow the engine's Unicode version, not a fixed IDNA table version.
 * - The "Unstable" property uses `toLowerCase()` in place of full case folding.
 * - CONTEXTJ accepts ZWNJ/ZWJ only after a virama (Canonical_Combining_Class=9, fixed list from
 *   Unicode 16.0); the ZWNJ joining-type rule is not evaluated, so such labels are rejected.
 * - Bidi classes are approximated by script membership.
 */
/** RFC 3492 decode of the part after `xn--`. Returns null on any error. */
export declare function punycodeDecode(input: string): string | null;
/** RFC 3492 encode. Returns null on overflow. */
export declare function punycodeEncode(input: string): string | null;
/** Validate one lowercase A-label (`xn--…`). Returns the U-label or null. */
export declare function decodeALabel(label: string): string | null;
/**
 * Validate a §5.2.2 domain `account.id`: lowercase ASCII DNS host name, no final dot, no IP
 * address, LDH labels or valid IDNA2008 A-labels.
 */
export declare function isValidClaimDomain(domain: string): boolean;
//# sourceMappingURL=idna.d.ts.map