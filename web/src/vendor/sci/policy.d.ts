/**
 * Pure index policy state for the protocol rules an indexer must apply across events:
 * - §5.3: a verified revocation is permanent, blocks new catalog admission, keeps existing
 *   entries (marked revoked), and survives the source disappearing. Timestamps do not override it.
 * - §6.5: timestamp acquisition failure never blocks or reverses admission.
 * - §8.1.2/§8.1.3: a 404 lookup proves nothing (status stays `unknown`).
 * - §8.1.4: repeat submissions do not duplicate registrations; account hints are unsigned.
 *
 * The state is an immutable value; {@link applyIndexEvent} returns a new state. Services can
 * mirror it in their database transactions.
 */
export interface CatalogEntry {
    readonly id: string;
    readonly keyX: string;
}
export interface IndexPolicyState {
    readonly revokedKeys: ReadonlySet<string>;
    readonly catalog: ReadonlyMap<string, CatalogEntry>;
    /** Publication digest → registered descriptor URLs. */
    readonly registrations: ReadonlyMap<string, ReadonlySet<string>>;
    /** Publication digests with at least one retained verified timestamp. */
    readonly timestamps: ReadonlySet<string>;
    /** Verified associations as `x|type|id`. Only verified §6.6 checks add entries. */
    readonly associations: ReadonlySet<string>;
}
export declare const EMPTY_INDEX_STATE: IndexPolicyState;
export type IndexEvent = {
    readonly type: 'revocation_verified';
    readonly keyX: string;
} | {
    readonly type: 'revocation_lookup_not_found';
    readonly keyX: string;
} | {
    readonly type: 'revocation_source_removed';
    readonly keyX: string;
} | {
    readonly type: 'admission_requested';
    readonly id: string;
    readonly keyX: string;
} | {
    readonly type: 'timestamp_verified';
    readonly id: string;
} | {
    readonly type: 'timestamp_unavailable';
    readonly id: string;
} | {
    readonly type: 'timestamp_lookup_not_found';
    readonly id: string;
} | {
    readonly type: 'location_registered';
    readonly id: string;
    readonly descriptor: string;
} | {
    readonly type: 'association_hint';
    readonly keyX: string;
    readonly account: {
        readonly type: string;
        readonly id: string;
    };
} | {
    readonly type: 'association_verified';
    readonly keyX: string;
    readonly account: {
        readonly type: string;
        readonly id: string;
    };
};
export type AdmissionDecision = {
    readonly decision: 'accept';
    readonly existing: boolean;
} | {
    readonly decision: 'reject';
    readonly reason: 'revoked_key';
};
/** §5.3/§6.5: decide whether a publication may be newly admitted. Existing entries stay admitted. */
export declare function decideAdmission(state: IndexPolicyState, id: string, keyX: string): AdmissionDecision;
export declare function keyStatus(state: IndexPolicyState, keyX: string): 'revoked' | 'unknown';
export declare function timestampStatus(state: IndexPolicyState, id: string): 'verified' | 'unknown';
export declare function isAssociationVerified(state: IndexPolicyState, keyX: string, account: {
    readonly type: string;
    readonly id: string;
}): boolean;
export declare function locationCount(state: IndexPolicyState): number;
export interface EventResult {
    readonly state: IndexPolicyState;
    readonly admission?: AdmissionDecision;
}
/** Apply one event and return the new state (and an admission decision for admission requests). */
export declare function applyIndexEvent(state: IndexPolicyState, event: IndexEvent): EventResult;
//# sourceMappingURL=policy.d.ts.map