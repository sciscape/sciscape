/**
 * Service policy constants (DESIGN.md "GET /api/policy"). The database seeds
 * operator-tunable values (rate intervals, lock TTL, proof bound) in
 * `sciscape_private.settings`; the values here are enforced in code.
 */
import { BASELINE_LIMITS, type Budget } from "./sci.ts";

/** Recorded with every location; identifies the admission policy implemented by this code. */
export const POLICY_VERSION = "2026-12-10";

export const LIMITS = {
  /** POST /api/submit/publication JSON body. */
  submissionBodyBytes: 16 * 1024,
  /** Descriptors per submission (operational limit, 413 when exceeded). */
  descriptorsPerSubmission: 10,
  /** Wall-clock budget for network verification; the short ownership lease is renewed while active. */
  verificationTimeoutMs: 150_000,
  /** Per outbound request. */
  outboundRequestTimeoutMs: 30_000,
  /** POST /api/submit/report JSON body. */
  reportBodyBytes: 8 * 1024,
  contentReasonChars: 2000,
  /** Revocation parts. */
  revocationRecordBytes: 4096,
  signatureBytes: 64,
  /** Timestamp sidecar or submitted timestamp file. */
  timestampFileBytes: 256 * 1024,
  timestampProofsPerFile: 16,
  /** One TimeStampResp from a TSA. */
  tsaResponseBytes: 64 * 1024,
  tsaRequestTimeoutMs: 20_000,
} as const;

/**
 * Verification budget: the baseline ZIP limit bounds total bytes, so a
 * non-baseline bundle can never exhaust the function (§2.1, §6).
 */
export const VERIFICATION_BUDGET: Partial<Budget> = {
  maxTotalBytes: BASELINE_LIMITS.zipBytes,
  maxManifestBytes: BASELINE_LIMITS.manifestBytes,
  maxMetadataBytes: BASELINE_LIMITS.metadataBytes,
  maxTextBytes: BASELINE_LIMITS.readmeBytes,
  maxEntries: BASELINE_LIMITS.files + 2,
  maxTimestampBytes: LIMITS.timestampFileBytes,
  maxTimestampProofs: LIMITS.timestampProofsPerFile,
};

/**
 * A reusable verified association older than this is retrieved again before
 * it counts for admission (SCI §5.2.1 permits reuse until expiry; Sciscape
 * rechecks weekly so removed claims stop qualifying).
 */
export const CLAIM_RECHECK_AFTER_MS = 7 * 24 * 3600 * 1000;

/** Rate-limit buckets (`rate_limit_take`). Intervals come from settings when present. */
export const BUCKETS = {
  submit: (ip: string) => `submit:${ip}`,
  revocation: (ip: string) => `revocation:${ip}`,
  timestamp: (ip: string) => `timestamp:${ip}`,
  report: (ip: string) => `report:${ip}`,
} as const;

export const DEFAULT_SUBMIT_INTERVAL_MS = 1000;
export const DEFAULT_REPORT_INTERVAL_MS = 10_000;
