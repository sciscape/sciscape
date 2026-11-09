/** SCI §5.2 external identity claims, §5.3 key revocation, §6.6 and §6.7 checks. */
import { type Budget } from './budget.ts';
import { type PublicJwk } from './ed25519.ts';
import { type JsonValue } from './json.ts';
import { type Instant } from './time.ts';
export interface Account {
    readonly type: string;
    readonly id: string;
}
export type AccountMethod = 'domain' | 'github' | 'huggingface';
export interface Claim {
    readonly publicKey: PublicJwk;
    readonly publicKeyBytes: Uint8Array;
    readonly account: Account;
    readonly note?: string;
    readonly name?: string;
    readonly expires: string;
    readonly expiresAt: Instant;
    readonly bytes: Uint8Array;
}
export interface Revocation {
    readonly publicKey: PublicJwk;
    readonly publicKeyBytes: Uint8Array;
    readonly bytes: Uint8Array;
}
/** Parse an account object `{type, id}` with exactly two string fields (§5.2.1). */
export declare function parseAccount(value: JsonValue | undefined, path?: string, requirement?: string): Account;
/** Validate an account against its method's rules (§5.2.2–§5.2.4). */
export declare function checkAccountMethod(account: Account): AccountMethod;
export interface ClaimLocation {
    readonly json: string;
    readonly sig: string;
}
/**
 * Hosting locations for a key claim (§5.2.2–§5.2.4), in the order they should be tried.
 * The account must already be valid for its method.
 */
export declare function claimLocations(account: Account, x: string): ClaimLocation[];
/** Parse and validate claim bytes (§5.2.1, §7) and verify its signature (§5.1). */
export declare function parseClaim(bytes: Uint8Array, signature: Uint8Array, budget?: Partial<Budget>): Claim;
export interface ClaimCheckOptions {
    /** Expected key, as the canonical JWK `x` value. */
    readonly expectedPublicKeyX: string;
    /** The account the association is being checked for. */
    readonly requestedAccount: Account;
    /** Current time. */
    readonly now: Date;
    /** True if a verified revocation for this key is known (§6.6). */
    readonly knownRevocation: boolean;
    /**
     * True if the bytes were retrieved from the account method's hosting location (§5.2, §6.6).
     * Bytes from any other source cannot establish an association.
     */
    readonly retrievedFromAccountLocation: boolean;
    readonly budget?: Partial<Budget>;
}
/** §6.6 key association checks over already retrieved claim bytes. */
export declare function verifyClaim(bytes: Uint8Array, signature: Uint8Array, options: ClaimCheckOptions): Claim;
/** §6.7 revocation checks. If `expectedPublicKeyX` is given, the record must name that key (§8.1.2). */
export declare function verifyRevocation(bytes: Uint8Array, signature: Uint8Array, options?: {
    readonly expectedPublicKeyX?: string;
    readonly budget?: Partial<Budget>;
}): Revocation;
//# sourceMappingURL=claims.d.ts.map