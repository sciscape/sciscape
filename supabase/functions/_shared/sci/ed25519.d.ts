import { type JsonValue } from './json.ts';
export interface PublicJwk {
    readonly kty: 'OKP';
    readonly crv: 'Ed25519';
    readonly x: string;
}
/** Validate a parsed JWK object (§5.1) and return the canonical JWK and raw key bytes. */
export declare function parsePublicJwk(value: JsonValue | undefined, path?: string): {
    jwk: PublicJwk;
    bytes: Uint8Array;
};
/** Decode a JWK `x` value, rejecting noncanonical base64url and invalid points. */
export declare function decodePublicKeyX(x: string, path?: string): Uint8Array;
/** True if `x` is a syntactically canonical key whose point passes the §5.1 checks. */
export declare function isCanonicalPublicKeyX(x: string): boolean;
/**
 * Verify a raw 64-byte Ed25519 signature over `message` with the given 32-byte public key.
 * Throws `invalid` issues on any failure.
 */
export declare function verifyEd25519(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, path?: string): void;
/** Sign with a 32-byte Ed25519 seed (RFC 8032 deterministic). Intended for publishing tools and tests. */
export declare function signEd25519(seed: Uint8Array, message: Uint8Array): Uint8Array;
/** Derive the public JWK for a 32-byte Ed25519 seed. */
export declare function publicJwkFromSeed(seed: Uint8Array): PublicJwk;
//# sourceMappingURL=ed25519.d.ts.map