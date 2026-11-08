/** RFC 3339 date-time parsing with exact comparison (no floating-point rounding). */
export interface Instant {
    /** Whole seconds since the Unix epoch (UTC). */
    readonly seconds: number;
    /** Fractional second as nanoseconds, 0..999_999_999. */
    readonly nanos: number;
}
/**
 * Parse an RFC 3339 §5.6 `date-time`. Returns null for invalid syntax or field values.
 * A leap second (`:60`) is accepted and treated as the last instant before the next minute.
 */
export declare function parseRfc3339(text: string): Instant | null;
export declare function instantFromDate(date: Date): Instant;
export declare function compareInstants(a: Instant, b: Instant): number;
/** Format a Date as RFC 3339 UTC with a trailing `Z`, omitting zero milliseconds. */
export declare function formatUtc(date: Date): string;
//# sourceMappingURL=time.d.ts.map