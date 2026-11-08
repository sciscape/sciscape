/**
 * Typed entry point for the vendored SCI library (`_shared/sci/`, managed by
 * `ops/vendor/sync-sci.sh`). Import SCI functions from here, never from the
 * bundle directly, so the type mapping lives in one place.
 */
// @ts-types="./sci/index.d.ts"
export * from "./sci/sci.bundle.js";
