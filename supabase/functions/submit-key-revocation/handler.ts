/**
 * POST /api/submit/key_revocation (DESIGN.md "Revocations and timestamps").
 * Multipart parts `revocation.json`, `revocation.json.sig`, optional
 * `revocation.json.sig.tsr`. The record is verified under SCI §6.7 (also for
 * unknown or blocked keys) and committed before the 200 response. Timestamp
 * proofs are checked under §6.8 and reported separately; their failure never
 * affects the revocation.
 */
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingInterval, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, serveJson } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { BUCKETS, DEFAULT_SUBMIT_INTERVAL_MS, LIMITS } from "../_shared/policy.ts";
import { toIssue, verifyRevocation, verifyRevocationTimestamps } from "../_shared/sci.ts";
import { retainVerifiedProofs, trustOptions } from "../_shared/timestamps.ts";

const RULES = {
  "revocation.json": { required: true, maxBytes: LIMITS.revocationRecordBytes },
  "revocation.json.sig": { required: true, maxBytes: LIMITS.signatureBytes },
  "revocation.json.sig.tsr": { required: false, maxBytes: LIMITS.timestampFileBytes },
} as const;

export async function handleRevocation(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  const body = await readBody(req, LIMITS.revocationRecordBytes + LIMITS.timestampFileBytes + 4096);
  const parts = parseMultipart(body, req.headers.get("content-type"), RULES);
  const record = parts.get("revocation.json")!;
  const signature = parts.get("revocation.json.sig")!;
  const tsr = parts.get("revocation.json.sig.tsr");

  await takeRateLimit(
    deps,
    BUCKETS.revocation(ip),
    await settingInterval(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS),
  );
  await checkBlocks(deps, { ip });

  let x: string;
  try {
    x = verifyRevocation(record, signature).publicKey.x;
  } catch (error) {
    const issue = toIssue(error);
    if (issue.outcome === "unsupported") {
      throw new ApiError(422, "unsupported_schema", `Unsupported schema: ${issue.message}`);
    }
    if (issue.outcome === "incomplete") throw new ApiError(413, "request_too_large", issue.message);
    throw new ApiError(422, "invalid_revocation", `Revocation failed verification (${issue.code}): ${issue.message}`);
  }

  const r = await deps.db.call<{ ok: boolean; x: string; status: string; created: boolean; verified_at: string }>(
    "record_revocation",
    [sqlArg.bytea(record), sqlArg.bytea(signature), sqlArg.timestamptz(deps.now())],
  );
  if (isRefusal(r)) throw refusalError(r);
  deps.log.info("revocation_recorded", { created: r.created });

  const response: Record<string, unknown> = {
    x: r.x ?? x,
    status: "revoked",
    verified_at: new Date(r.verified_at).toISOString(),
  };
  if (tsr) {
    const result = await verifyRevocationTimestamps(
      record,
      signature,
      tsr,
      trustOptions(deps.config.timestampTrust, deps.now()),
    );
    try {
      const summary = await retainVerifiedProofs(deps, tsr, result, signature, "revocation");
      response.timestamps = { outcome: result.outcome, ...summary };
    } catch (error) {
      // 404: an earlier, different record for this key is the retained one.
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      response.timestamps = {
        outcome: result.outcome,
        error: { code: "not_retained", message: "Proofs do not cover the retained revocation signature" },
      };
    }
  }
  return jsonResponse(200, response);
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleRevocation(req, getDeps()));
}
