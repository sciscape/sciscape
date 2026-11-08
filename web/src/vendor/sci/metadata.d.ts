/** SCI §4 publication metadata (`sci.json`) and §6.3 metadata checks. */
import { type Budget } from './budget.ts';
import { type JsonValue } from './json.ts';
import type { ManifestEntry } from './manifest.ts';
export interface Category {
    readonly scheme: string;
    readonly code: string;
}
export interface DisplayItem {
    readonly path: string;
    readonly caption?: string;
}
export declare const CITATION_RELATIONS: readonly ["uses", "reviews", "supports", "challenges", "supersedes"];
export type CitationRelation = (typeof CITATION_RELATIONS)[number];
export interface Citation {
    readonly target: string;
    readonly relations?: readonly CitationRelation[];
    readonly reason?: string;
    /** Derived equivalence key (not a wire field). */
    readonly targetKey: string;
    readonly targetKind: 'sci' | 'doi' | 'url';
}
export interface Metadata {
    readonly title: string;
    readonly abstract: string;
    readonly categories?: readonly Category[];
    readonly keywords?: readonly string[];
    readonly display?: readonly DisplayItem[];
    readonly citations?: readonly Citation[];
}
/**
 * Validate parsed sci.json against §4 given the manifest's listed files (for display paths).
 */
export declare function validateMetadata(value: JsonValue, files: ReadonlyMap<string, ManifestEntry>): Metadata;
/** Parse and validate sci.json bytes (§7 + §4). */
export declare function parseMetadata(bytes: Uint8Array, files: ReadonlyMap<string, ManifestEntry>, budget?: Partial<Budget>): Metadata;
//# sourceMappingURL=metadata.d.ts.map