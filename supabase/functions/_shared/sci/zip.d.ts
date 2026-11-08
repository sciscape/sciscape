import { type IncrementalHash } from './hash.ts';
import type { ByteSource } from './source.ts';
export declare const LOCAL_HEADER_SIG = 67324752;
export declare const CENTRAL_HEADER_SIG = 33639248;
export declare const EOCD_SIG = 101010256;
export interface ZipEntry {
    /** Index in archive order. */
    readonly index: number;
    /** ASCII filename. */
    readonly name: string;
    readonly crc32: number;
    readonly size: number;
    /** Offset of the local file header. */
    readonly localOffset: number;
    /** Offset of the first data byte (local header + filename; extra fields are prohibited). */
    readonly dataOffset: number;
}
export interface ZipDirectory {
    readonly size: number;
    readonly centralOffset: number;
    readonly centralSize: number;
    readonly entries: readonly ZipEntry[];
    /** Raw central directory bytes (for whole-archive hashing). */
    readonly centralBytes: Uint8Array;
    /** Raw EOCD bytes. */
    readonly eocdBytes: Uint8Array;
}
/** Wrap a source read so I/O failures are `incomplete`, not `invalid`. */
export declare function readSource(source: ByteSource, offset: number, length: number): Promise<Uint8Array>;
/**
 * Read and check the EOCD record and central directory (§2.2). Data and local headers are not
 * read; use {@link readZipEntry} or {@link streamZipEntry}. This is all a range-reading client
 * needs to locate any entry's bytes.
 */
export declare function readZipDirectory(source: ByteSource, maxEntries?: number): Promise<ZipDirectory>;
/** Byte range of an entry's data, for HTTP range requests. */
export interface ZipEntryRange {
    readonly name: string;
    /** Start of the local header (inclusive). */
    readonly headerOffset: number;
    /** Start of the file data (inclusive). */
    readonly dataOffset: number;
    /** One past the last data byte. */
    readonly end: number;
    readonly size: number;
    readonly crc32: number;
}
/** Locate an entry's local header and data range from a checked central directory. */
export declare function locateZipEntry(dir: ZipDirectory, name: string): ZipEntryRange | undefined;
/** Check a local header against its central entry. */
export declare function checkLocalHeader(header: Uint8Array, entry: ZipEntry): void;
export interface StreamEntryOptions {
    readonly chunkBytes?: number;
    /** Additional hashers fed with the entry's data. */
    readonly hashers?: readonly Pick<IncrementalHash, 'update'>[];
    /** Hashers fed with the local header and data, in archive order (whole-ZIP hashing). */
    readonly archiveHashers?: readonly IncrementalHash[];
    /** Receive data chunks (e.g. to retain verified bytes). */
    readonly onChunk?: (chunk: Uint8Array) => void;
}
/** Read an entry's local header and stream its data, checking header agreement and CRC-32. */
export declare function streamZipEntry(source: ByteSource, entry: ZipEntry, options?: StreamEntryOptions): Promise<void>;
/** Read an entry fully into memory (caller must bound `entry.size`). */
export declare function readZipEntry(source: ByteSource, entry: ZipEntry, chunkBytes?: number): Promise<Uint8Array>;
/** Verify that the entry list is exactly manifest.json, manifest.json.sig, then the sorted listed paths. */
export declare function checkZipInventory(entries: readonly ZipEntry[], listed: Iterable<string>): void;
/** Compare ASCII strings by byte value. */
export declare function compareAscii(a: string, b: string): number;
export interface ZipInputEntry {
    readonly name: string;
    readonly data: Uint8Array;
}
/**
 * Produce the canonical ZIP (§2.2) as a sequence of byte chunks, in order. Entries must already be
 * in canonical order; use {@link canonicalZipEntries}. Suitable for streaming responses.
 */
export declare function canonicalZipChunks(entries: readonly ZipInputEntry[]): Generator<Uint8Array>;
/** Order entries canonically: manifest.json, manifest.json.sig, then listed paths by ASCII order. */
export declare function canonicalZipEntries(manifestBytes: Uint8Array, signature: Uint8Array, files: ReadonlyMap<string, Uint8Array>): ZipInputEntry[];
/** Build the exact canonical ZIP bytes (§2.2) in memory. */
export declare function buildCanonicalZip(manifestBytes: Uint8Array, signature: Uint8Array, files: ReadonlyMap<string, Uint8Array>): Uint8Array;
/**
 * Read one or more consecutive entries with a single source read (one HTTP range request),
 * checking each local header and CRC-32. Returns the data of each entry in order.
 */
export declare function readZipEntriesSpan(source: ByteSource, entries: readonly ZipEntry[]): Promise<Uint8Array[]>;
//# sourceMappingURL=zip.d.ts.map