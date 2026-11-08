/**
 * Outcome vocabulary and structured error records.
 *
 * SCI §6 requires implementations to distinguish failed checks (`invalid`), unknown
 * schemas (`unsupported`), and checks that could not be completed (`incomplete`).
 */
export type Outcome = 'valid' | 'invalid' | 'unsupported' | 'incomplete';
/** A structured description of one failed or uncompleted check. */
export interface SciIssue {
    /** Stable machine-readable code, e.g. `json.duplicate_key`. */
    readonly code: string;
    /** Outcome class this issue implies. */
    readonly outcome: Exclude<Outcome, 'valid'>;
    /** SCI protocol section (or external rule) that the check enforces, e.g. `§3.1`. */
    readonly requirement: string;
    /** Location inside the input: a JSON pointer, a bundle path, or a byte offset. */
    readonly path?: string;
    /** A short rendering of the observed offending value, when safe to report. */
    readonly observed?: string;
    /** Human-readable explanation. */
    readonly message: string;
}
/** Result of a check that yields a value on success. */
export type CheckResult<T> = {
    readonly outcome: 'valid';
    readonly value: T;
    readonly issues: readonly SciIssue[];
} | {
    readonly outcome: Exclude<Outcome, 'valid'>;
    readonly issues: readonly SciIssue[];
};
/** Thrown internally by validators; converted to a {@link CheckResult} at API boundaries. */
export declare class SciError extends Error {
    readonly issue: SciIssue;
    constructor(issue: SciIssue);
    get outcome(): Exclude<Outcome, 'valid'>;
}
interface IssueInput {
    readonly path?: string | undefined;
    readonly observed?: unknown;
}
/** Throw an `invalid` issue. */
export declare function fail(code: string, requirement: string, message: string, extra?: IssueInput): never;
/** Throw an `unsupported` issue. */
export declare function unsupported(code: string, requirement: string, message: string, extra?: IssueInput): never;
/** Throw an `incomplete` issue (unavailable data or a local limit). */
export declare function incomplete(code: string, requirement: string, message: string, extra?: IssueInput): never;
/** Assert a condition, throwing an `invalid` issue otherwise. */
export declare function check(condition: unknown, code: string, requirement: string, message: string, extra?: IssueInput): asserts condition;
export declare function issueFrom(outcome: Exclude<Outcome, 'valid'>, code: string, requirement: string, message: string, extra?: IssueInput): SciIssue;
/** Convert any thrown value into an issue. Unknown exceptions are reported as `invalid`. */
export declare function toIssue(error: unknown): SciIssue;
/** Run a synchronous validator and capture its outcome. */
export declare function capture<T>(fn: () => T): CheckResult<T>;
/** Run an asynchronous validator and capture its outcome. */
export declare function captureAsync<T>(fn: () => Promise<T>): Promise<CheckResult<T>>;
/** Unwrap a valid result or rethrow its first issue. */
export declare function unwrap<T>(result: CheckResult<T>): T;
export {};
//# sourceMappingURL=errors.d.ts.map