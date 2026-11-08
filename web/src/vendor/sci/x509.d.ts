import { type AlgorithmId, type DerTime } from './der.ts';
export declare const OID: {
    readonly rsaEncryption: "1.2.840.113549.1.1.1";
    readonly sha256WithRSA: "1.2.840.113549.1.1.11";
    readonly sha384WithRSA: "1.2.840.113549.1.1.12";
    readonly sha512WithRSA: "1.2.840.113549.1.1.13";
    readonly rsassaPss: "1.2.840.113549.1.1.10";
    readonly mgf1: "1.2.840.113549.1.1.8";
    readonly ecPublicKey: "1.2.840.10045.2.1";
    readonly ecdsaSha256: "1.2.840.10045.4.3.2";
    readonly ecdsaSha384: "1.2.840.10045.4.3.3";
    readonly ecdsaSha512: "1.2.840.10045.4.3.4";
    readonly p256: "1.2.840.10045.3.1.7";
    readonly p384: "1.3.132.0.34";
    readonly p521: "1.3.132.0.35";
    readonly ed25519: "1.3.101.112";
    readonly sha1: "1.3.14.3.2.26";
    readonly sha256: "2.16.840.1.101.3.4.2.1";
    readonly sha384: "2.16.840.1.101.3.4.2.2";
    readonly sha512: "2.16.840.1.101.3.4.2.3";
    readonly basicConstraints: "2.5.29.19";
    readonly keyUsage: "2.5.29.15";
    readonly extKeyUsage: "2.5.29.37";
    readonly subjectKeyIdentifier: "2.5.29.14";
    readonly authorityKeyIdentifier: "2.5.29.35";
    readonly subjectAltName: "2.5.29.17";
    readonly crlDistributionPoints: "2.5.29.31";
    readonly authorityInfoAccess: "1.3.6.1.5.5.7.1.1";
    readonly crlNumber: "2.5.29.20";
    readonly crlReason: "2.5.29.21";
    readonly timeStamping: "1.3.6.1.5.5.7.3.8";
};
export type HashName = 'SHA-256' | 'SHA-384' | 'SHA-512';
export declare function hashNameOf(o: string): HashName | undefined;
export interface Extension {
    readonly critical: boolean;
    readonly value: Uint8Array;
}
export interface Certificate {
    readonly der: Uint8Array;
    readonly tbs: Uint8Array;
    readonly version: number;
    /** Serial number INTEGER content octets. */
    readonly serial: Uint8Array;
    readonly tbsSignatureAlgorithm: AlgorithmId;
    readonly signatureAlgorithm: AlgorithmId;
    readonly signature: Uint8Array;
    /** DER of the issuer Name. */
    readonly issuer: Uint8Array;
    /** DER of the subject Name. */
    readonly subject: Uint8Array;
    readonly notBefore: DerTime;
    readonly notAfter: DerTime;
    /** DER of SubjectPublicKeyInfo. */
    readonly spki: Uint8Array;
    readonly publicKeyAlgorithm: AlgorithmId;
    readonly publicKey: Uint8Array;
    readonly extensions: ReadonlyMap<string, Extension>;
}
export declare function parseCertificate(der: Uint8Array): Certificate;
export interface BasicConstraints {
    readonly ca: boolean;
    readonly pathLen?: number;
}
export declare function basicConstraints(cert: Certificate): BasicConstraints | undefined;
/** keyUsage bits (0 digitalSignature, 1 nonRepudiation, 5 keyCertSign, 6 cRLSign), or undefined if absent. */
export declare function keyUsage(cert: Certificate): Set<number> | undefined;
export declare function extKeyUsage(cert: Certificate): {
    readonly critical: boolean;
    readonly purposes: readonly string[];
} | undefined;
export declare function subjectKeyIdentifier(cert: Certificate): Uint8Array | undefined;
/** Extensions this implementation processes; any other critical extension makes a certificate unusable. */
export declare const PROCESSED_CERT_EXTENSIONS: ReadonlySet<string>;
export interface RevokedEntry {
    readonly serial: Uint8Array;
    readonly revocationDate: DerTime;
}
export interface Crl {
    readonly der: Uint8Array;
    readonly tbs: Uint8Array;
    readonly tbsSignatureAlgorithm: AlgorithmId;
    readonly signatureAlgorithm: AlgorithmId;
    readonly signature: Uint8Array;
    readonly issuer: Uint8Array;
    readonly thisUpdate: DerTime;
    readonly nextUpdate?: DerTime;
    readonly revoked: readonly RevokedEntry[];
    readonly extensions: ReadonlyMap<string, Extension>;
    /** True if any CRL or entry extension is critical and unprocessed. */
    readonly hasUnprocessedCritical: boolean;
}
export declare function parseCrl(der: Uint8Array): Crl;
/** Decode every PEM block with the given label (e.g. `CERTIFICATE`, `X509 CRL`). */
export declare function pemBlocks(text: string, label: string): Uint8Array[];
/** Accept DER bytes or PEM text (as bytes or string) and return DER blocks. */
export declare function toDerList(input: Uint8Array | string, label: string): Uint8Array[];
/**
 * Verify `signature` over `data` using a SubjectPublicKeyInfo and a signature algorithm.
 * For CMS `rsaEncryption` signer infos, pass the digest algorithm's hash as `digestHash`.
 * SHA-1-based signatures are rejected. Returns false on any failure.
 */
export declare function verifySignature(spki: Uint8Array, keyAlgorithm: AlgorithmId, sigAlgorithm: AlgorithmId, data: Uint8Array, signature: Uint8Array, digestHash?: HashName): Promise<boolean>;
/** Verify that `cert` (or a CRL's TBS) was signed by `issuer`. */
export declare function verifySignedBy(tbs: Uint8Array, sigAlg: AlgorithmId, signature: Uint8Array, issuer: Certificate): Promise<boolean>;
export declare function sameAlgorithm(a: AlgorithmId, b: AlgorithmId): boolean;
//# sourceMappingURL=x509.d.ts.map