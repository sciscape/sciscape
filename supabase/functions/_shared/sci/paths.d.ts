/** Validate one path's syntax under §3.1 (not conflicts). */
export declare function checkPathSyntax(path: string, jsonPath?: string): void;
/** True if `path` satisfies §3.1 syntax and the §3 root rule. */
export declare function isValidManifestPath(path: string): boolean;
/** Validate a full set of manifest paths: syntax, root rule, and case-insensitive conflicts. */
export declare function checkManifestPaths(paths: Iterable<string>): void;
//# sourceMappingURL=paths.d.ts.map