/**
 * SCI §2.1 display files: the streaming PNG structure check required for baseline status.
 * It keeps a few bytes of state and does not verify CRCs or decode the image.
 */
export declare const DISPLAY_LIMITS: Readonly<{
    bytes: 2097152;
    pixels: 8000000;
    dimension: 8192;
}>;
/** True if the path and size allow a baseline display file. */
export declare function isDisplayCandidate(path: string, bytes: number): boolean;
/** Streaming §2.1 checks: signature, chunk layout, IHDR dimensions, no animation chunks. */
export declare class PngStructure {
    private stage;
    private readonly pending;
    private filled;
    private skip;
    private failed;
    update(chunk: Uint8Array): void;
    private consume;
    /** True if the bytes received so far are one complete file that passes the checks. */
    get ok(): boolean;
}
//# sourceMappingURL=png.d.ts.map