/**
 * POST /api/submit/report (DESIGN.md "Reports and moderation"). JSON body
 * `{id, kind, descriptor?, reason}`:
 *
 * - `mirror_failure`: descriptor must be registered for the ID; records the
 *   browser report and schedules a server recheck (never disables a mirror).
 * - `content`: no descriptor; bounded text reason; creates a private case.
 *   Complaint text is stored, never fetched or interpreted.
 *
 * Rate-limited per IP; identical open reports combine. 202 with `report_id`.
 */
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingInterval, takeRateLimit } from "../_shared/guards.ts";
import {
  ApiError,
  jsonResponse,
  parseStrictObject,
  readBody,
  requireJsonContentType,
  serveJson,
} from "../_shared/http.ts";
import { BUCKETS, DEFAULT_REPORT_INTERVAL_MS, LIMITS } from "../_shared/policy.ts";
import { checkText, isDigest, type JsonObject } from "../_shared/sci.ts";

const MIRROR_REASON = /^[a-z][a-z0-9_]{0,63}$/;
const DESCRIPTOR_URL = /^https:\/\/[^/?#@\s]+(\/[^\s]*)?$/;

export interface ReportRequest {
  readonly id: string;
  readonly kind: "mirror_failure" | "content";
  readonly descriptor: string | null;
  readonly reason: string;
}

function str(obj: JsonObject, key: string): string | undefined {
  const v = obj.get(key);
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ApiError(400, "malformed_request", `${key} must be a string`);
  return v;
}

export function parseReport(bytes: Uint8Array): ReportRequest {
  const obj = parseStrictObject(bytes, ["id", "kind", "descriptor", "reason"]);
  const id = str(obj, "id");
  const kind = str(obj, "kind");
  const descriptor = str(obj, "descriptor");
  const reason = str(obj, "reason");
  if (!id || !isDigest(id)) {
    throw new ApiError(400, "malformed_request", "id must be a bare 64-character lowercase digest");
  }
  if (reason === undefined) throw new ApiError(400, "malformed_request", "reason is required");
  if (kind === "mirror_failure") {
    if (!descriptor || !DESCRIPTOR_URL.test(descriptor) || descriptor.length > 2048) {
      throw new ApiError(400, "malformed_request", "mirror_failure requires an HTTPS descriptor URL");
    }
    if (!MIRROR_REASON.test(reason)) {
      throw new ApiError(400, "malformed_request", "mirror_failure reason must match ^[a-z][a-z0-9_]{0,63}$");
    }
    return { id, kind, descriptor, reason };
  }
  if (kind === "content") {
    if (descriptor !== undefined) throw new ApiError(400, "malformed_request", "content reports take no descriptor");
    try {
      checkText(reason, { controls: true, nonblank: true, maxCodePoints: LIMITS.contentReasonChars });
    } catch {
      throw new ApiError(
        400,
        "malformed_request",
        `content reason must be nonblank text of at most ${LIMITS.contentReasonChars} characters`,
      );
    }
    return { id, kind, descriptor: null, reason };
  }
  throw new ApiError(400, "malformed_request", "kind must be mirror_failure or content");
}

export async function handleReport(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  requireJsonContentType(req);
  const report = parseReport(await readBody(req, LIMITS.reportBodyBytes));

  await takeRateLimit(deps, BUCKETS.report(ip), await settingInterval(deps, "reports", DEFAULT_REPORT_INTERVAL_MS));
  await checkBlocks(deps, { ip });

  const r = await deps.db.call<{ ok: boolean; report_id: string; combined: boolean }>("record_report", [
    sqlArg.text(report.id),
    sqlArg.text(report.kind),
    sqlArg.text(report.descriptor),
    sqlArg.text(report.reason),
  ]);
  if (isRefusal(r)) throw refusalError(r);
  deps.log.info("report_recorded", { kind: report.kind, combined: r.combined });
  return jsonResponse(202, { report_id: r.report_id });
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleReport(req, getDeps()));
}
