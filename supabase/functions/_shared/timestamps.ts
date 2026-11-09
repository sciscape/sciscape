/**
 * SCI §6.8 proof checks under the configured trust policy and bounded
 * retention through `record_timestamp_proof`.
 */
import type { Deps, TimestampTrust } from "./config.ts";
import { isRefusal, refusalError, sqlArg } from "./db.ts";
import { ApiError } from "./http.ts";
import { VERIFICATION_BUDGET } from "./policy.ts";
import { sha256, type TimestampFileResult, type TimestampProof, type TimestampTrustOptions } from "./sci.ts";

export type Retention = "retained" | "already_retained" | "limit_reached";

/** One entry of the per-value results returned to clients. */
export interface ProofReport {
  readonly offset: number;
  readonly bytes: number;
  readonly result: TimestampProof["result"];
  readonly gen_time?: string;
  readonly accuracy_seconds?: number;
  readonly tsa?: string;
  readonly retention?: Retention;
  readonly issue?: string;
}

export interface RetentionSummary {
  readonly framing: TimestampFileResult["framing"];
  readonly retained_count: number;
  readonly results: ProofReport[];
}

export function trustOptions(trust: TimestampTrust, now: Date): TimestampTrustOptions {
  return {
    trustAnchors: trust.trustAnchors,
    intermediates: trust.intermediates,
    crls: trust.crls,
    revocationPolicy: trust.revocationPolicy,
    verificationTime: trust.verificationTime?.() ?? now,
    budget: VERIFICATION_BUDGET,
  };
}

export function tsaLabel(p: TimestampProof): string {
  return (p.tsa?.name ?? p.tsa?.subject ?? "unknown").slice(0, 500);
}

export function trustResult(deps: Deps, p: TimestampProof): Record<string, unknown> {
  return {
    result: p.result,
    revocation_policy: deps.config.timestampTrust.revocationPolicy,
    tsa_certificate_sha256: p.tsa?.certificateSha256 ?? null,
    tsa_subject: p.tsa?.subject ?? null,
    serial_number: p.serialNumber ?? null,
    policy: p.policy ?? null,
    accuracy_seconds: p.accuracySeconds ?? null,
  };
}

/** Retain every verified proof of `result` (computed over `file`) for `signature`. */
export async function retainVerifiedProofs(
  deps: Deps,
  file: Uint8Array,
  result: TimestampFileResult,
  signature: Uint8Array,
  source: "job" | "submission" | "revocation",
): Promise<RetentionSummary> {
  const sigHash = sha256(signature);
  let retainedCount: number | undefined;
  const results: ProofReport[] = [];
  for (const p of result.proofs) {
    const base: ProofReport = {
      offset: p.offset,
      bytes: p.bytes,
      result: p.result,
      ...(p.genTime ? { gen_time: p.genTime } : {}),
      ...(p.accuracySeconds !== undefined ? { accuracy_seconds: p.accuracySeconds } : {}),
      ...(p.tsa ? { tsa: tsaLabel(p) } : {}),
      ...(p.issue ? { issue: p.issue.code } : {}),
    };
    if (p.result !== "verified" || !p.genTime) {
      results.push(base);
      continue;
    }
    const r = await deps.db.call<{ ok: boolean; status: Retention; retained_count: number }>("record_timestamp_proof", [
      sqlArg.bytea(sigHash),
      sqlArg.bytea(file.slice(p.offset, p.offset + p.bytes)),
      sqlArg.timestamptz(p.genTime),
      sqlArg.text(tsaLabel(p)),
      sqlArg.text(source),
      sqlArg.jsonb(trustResult(deps, p)),
    ]);
    if (isRefusal(r)) throw refusalError(r);
    retainedCount = r.retained_count;
    results.push({ ...base, retention: r.status });
  }
  if (retainedCount === undefined) {
    retainedCount = (await deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sigHash)])) ?? 0;
  }
  return { framing: result.framing, retained_count: retainedCount, results };
}

/**
 * The error for a submitted file of which nothing was retained or already
 * present: 413 when only the proof bound prevented retention, 403 when proofs
 * were valid but untrusted, otherwise 422.
 */
export function noRetentionError(summary: RetentionSummary): ApiError {
  const r = summary.results;
  if (r.some((p) => p.retention === "limit_reached")) {
    return new ApiError(413, "proof_limit_reached", "The retained proof limit for this signature is reached");
  }
  if (r.length > 0 && r.every((p) => p.result === "untrusted")) {
    return new ApiError(403, "untrusted_timestamp", "No proof chains to a trusted timestamp authority");
  }
  if (r.some((p) => p.result === "incomplete") && !r.some((p) => p.result === "invalid")) {
    return new ApiError(422, "timestamp_unverifiable", "Proofs could not be checked under the trust policy");
  }
  return new ApiError(422, "invalid_timestamp", "No supplied timestamp proof passed verification");
}

export function anyRetained(summary: RetentionSummary): boolean {
  return summary.results.some((p) => p.retention === "retained" || p.retention === "already_retained");
}
