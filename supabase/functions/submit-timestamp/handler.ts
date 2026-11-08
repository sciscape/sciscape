/**
 * POST /api/submit/timestamp (DESIGN.md "Revocations and timestamps").
 * Multipart parts `id` and `manifest.json.sig.tsr`. Requires an admitted
 * publication (retained verified manifest and signature), checks each proof
 * under SCI §6.8 against the retained signature, and retains a bounded set of
 * trusted proofs. 200 with `id`, `retained_count`, and per-value results when
 * at least one proof is retained or already present.
 */
import type { Deps } from "../_shared/config.ts";
import { sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingInterval, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, serveJson } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { BUCKETS, DEFAULT_SUBMIT_INTERVAL_MS, LIMITS } from "../_shared/policy.ts";
import { isDigest, verifyTimestampFile } from "../_shared/sci.ts";
import { anyRetained, noRetentionError, retainVerifiedProofs, trustOptions } from "../_shared/timestamps.ts";

const RULES = {
  "id": { required: true, maxBytes: 64 },
  "manifest.json.sig.tsr": { required: true, maxBytes: LIMITS.timestampFileBytes },
} as const;

export async function handleTimestamp(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  const body = await readBody(req, LIMITS.timestampFileBytes + 4096);
  const parts = parseMultipart(body, req.headers.get("content-type"), RULES);
  const id = new TextDecoder().decode(parts.get("id")!);
  if (!isDigest(id)) throw new ApiError(400, "malformed_request", "id must be a bare 64-character lowercase digest");
  const file = parts.get("manifest.json.sig.tsr")!;
  if (file.length === 0) throw new ApiError(400, "malformed_request", "Empty timestamp file");

  await takeRateLimit(
    deps,
    BUCKETS.timestamp(ip),
    await settingInterval(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS),
  );
  await checkBlocks(deps, { ip, id });

  const signature = await deps.db.call<Uint8Array | null>("publication_signature", [sqlArg.text(id)]);
  if (!signature) throw new ApiError(404, "not_found", "No admitted publication with this id");

  const result = await verifyTimestampFile(file, signature, trustOptions(deps.config.timestampTrust, deps.now()));
  const summary = await retainVerifiedProofs(deps, file, result, signature, "submission");
  if (!anyRetained(summary)) throw noRetentionError(summary);
  return jsonResponse(200, {
    id,
    retained_count: summary.retained_count,
    outcome: result.outcome,
    framing: summary.framing,
    results: summary.results,
  });
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleTimestamp(req, getDeps()));
}
