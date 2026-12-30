/** Sciscape editorial ratings. The database authorizes the verified key and rubric at write time. */
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingRateLimit, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, serveJson } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { DEFAULT_SUBMIT_INTERVAL_MS } from "../_shared/policy.ts";
import {
  checkText,
  isObject,
  JsonNumber,
  type JsonValue,
  parseJsonBytes,
  parsePublicJwk,
  parseRfc3339,
  sha256Hex,
  toIssue,
  verifyEd25519,
} from "../_shared/sci.ts";

const LIMIT = 16 * 1024;
const DIMENSIONS = ["consequence", "surprise", "leverage", "insight", "wow"];
const PARTS = {
  "rating.json": { required: true, maxBytes: LIMIT },
  "rating.json.sig": { required: true, maxBytes: 64 },
} as const;

function object(v: JsonValue | undefined, required: string[], optional: string[] = []) {
  if (
    !isObject(v) || required.some((k) => !v.has(k)) ||
    [...v.keys()].some((k) => !required.includes(k) && !optional.includes(k))
  ) {
    throw new Error("Missing or unexpected rating fields");
  }
  return v;
}

function text(v: JsonValue | undefined, limit: number) {
  if (typeof v !== "string") throw new Error("Expected rating text");
  checkText(v, { nonblank: true, controls: true, maxCodePoints: limit });
  return v;
}

export function verifyRating(bytes: Uint8Array, signature: Uint8Array) {
  try {
    if (bytes.length > LIMIT) throw new Error("Rating exceeds 16 KiB");
    const r = object(parseJsonBytes(bytes, { maxDepth: 8 }), [
      "schema",
      "public_key",
      "target",
      "revision",
      "run_id",
      "assessed_at",
      "assessment",
    ]);
    if (r.get("schema") !== "sciscape-rating/0.1") throw new Error("Unsupported rating schema");
    const key = parsePublicJwk(r.get("public_key"));
    const target = text(r.get("target"), 75);
    if (!/^sci:sha256:[0-9a-f]{64}$/.test(target)) throw new Error("Invalid target");
    const rev = r.get("revision");
    if (
      !(rev instanceof JsonNumber) || !rev.isCanonicalNonnegativeInteger() ||
      rev.value < 1 || rev.value > 2147483647
    ) throw new Error("Invalid revision");
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text(r.get("run_id"), 36))) {
      throw new Error("Expected a run UUID");
    }
    const at = text(r.get("assessed_at"), 27);
    if (!/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:[0-5]\d(?:\.\d{1,6})?Z$/.test(at) || !parseRfc3339(at)) {
      throw new Error("Expected a UTC assessment timestamp");
    }
    const a = object(r.get("assessment"), ["rubric", "model", "scores"], ["note"]);
    if (a.get("rubric") !== "discovery/0.1") throw new Error("Unsupported rubric");
    const model = text(a.get("model"), 128);
    if (model !== model.trim() || /[\r\n\t]/.test(model)) throw new Error("Invalid model identifier");
    if (a.has("note")) text(a.get("note"), 2000);
    const scores = object(a.get("scores"), DIMENSIONS);
    for (const dimension of DIMENSIONS) {
      const entry = object(scores.get(dimension), ["score", "reason"]);
      const score = entry.get("score");
      if (!(score instanceof JsonNumber) || !/^[0-4]$/.test(score.raw)) throw new Error("Expected integer score 0–4");
      text(entry.get("reason"), 1000);
    }
    verifyEd25519(key.bytes, bytes, signature);
    return { keyX: key.jwk.x, id: target.slice(11), model };
  } catch (error) {
    throw new ApiError(422, "invalid_rating", error instanceof Error ? error.message : toIssue(error).message);
  }
}

function decodeBase64(v: JsonValue | undefined, max: number) {
  if (typeof v !== "string" || !v.length || v.length > 4 * Math.ceil(max / 3)) throw new Error("Invalid base64 length");
  const raw = atob(v);
  if (raw.length > max || btoa(raw) !== v) throw new Error("Expected canonical base64");
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function decodeRecord(item: JsonValue) {
  const pair = object(item, ["record_base64", "signature_base64"]);
  const record_base64 = pair.get("record_base64");
  const signature_base64 = pair.get("signature_base64");
  const bytes = decodeBase64(record_base64, LIMIT);
  const signature = decodeBase64(signature_base64, 64);
  return { wire: { record_base64, signature_base64 }, bytes, signature };
}

// The existing details-only form and the combined form share one strict parser.
export function verifyBatch(body: Uint8Array) {
  try {
    const envelope = object(parseJsonBytes(body, { maxDepth: 4 }), ["details"], ["ratings"]);
    const items = envelope.get("details");
    if (!Array.isArray(items) || !items.length || items.length > 16) throw new Error("Expected 1–16 records");
    const summaries = envelope.get("ratings");
    const series = new Set<string>();
    const parents = new Set<string>();
    let signer: string | undefined;
    if (summaries !== undefined && (!Array.isArray(summaries) || summaries.length !== items.length)) {
      throw new Error("Expected one rating per attachment");
    }
    const ratings = summaries?.map((item) => {
      const { wire, bytes, signature } = decodeRecord(item);
      const { keyX, id, model } = verifyRating(bytes, signature);
      signer ??= keyX;
      if (keyX !== signer) throw new Error("Mixed signing keys");
      const slot = id + ":" + model;
      if (series.has(slot)) throw new Error("Duplicate publication and model");
      series.add(slot);
      return { wire, digest: sha256Hex(bytes) };
    });
    const details = items.map((item, index) => {
      const { wire, bytes, signature } = decodeRecord(item);
      const r = object(parseJsonBytes(bytes, { maxDepth: 8 }), [
        "schema",
        "public_key",
        "rating_id",
        "findings",
        "hook",
        "demonstration",
        "low_confidence",
      ]);
      if (r.get("schema") !== "sciscape-rating-details/0.1") throw new Error("Unsupported details schema");
      const key = parsePublicJwk(r.get("public_key"));
      signer ??= key.jwk.x;
      if (signer !== key.jwk.x) throw new Error("Mixed signing keys");
      const id = text(r.get("rating_id"), 64);
      if (!/^[0-9a-f]{64}$/.test(id) || parents.has(id)) throw new Error("Invalid or duplicate rating ID");
      if (ratings && ratings[index]!.digest !== id) throw new Error("Mismatched rating ID");
      parents.add(id);
      text(r.get("hook"), 500);
      text(r.get("demonstration"), 2000);
      const low = r.get("low_confidence");
      if (
        !Array.isArray(low) || low.some((k) => typeof k !== "string" || !DIMENSIONS.includes(k)) ||
        new Set(low).size !== low.length
      ) throw new Error("Invalid low confidence dimensions");
      const findings = r.get("findings");
      if (!Array.isArray(findings) || !findings.length || findings.length > 64) {
        throw new Error("Expected 1–64 findings");
      }
      const ids = new Set<string>();
      for (const finding of findings) {
        const f = object(finding, ["id", "claim", "source", "evidence_quote", "estimates"]);
        const label = text(f.get("id"), 8);
        if (!/^F[1-9][0-9]*$/.test(label) || ids.has(label)) throw new Error("Invalid or duplicate finding ID");
        ids.add(label);
        text(f.get("claim"), 2000);
        text(f.get("source"), 1000);
        text(f.get("evidence_quote"), 1000);
        const estimates = object(f.get("estimates"), DIMENSIONS);
        for (const dimension of DIMENSIONS) {
          const score = estimates.get(dimension);
          if (!(score instanceof JsonNumber) || !/^[0-4]$/.test(score.raw)) {
            throw new Error("Expected integer estimate 0–4");
          }
        }
      }
      verifyEd25519(key.bytes, bytes, signature);
      return wire;
    });
    return { ratings: ratings?.map((r) => r.wire), details };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "invalid_rating_details", error instanceof Error ? error.message : toIssue(error).message);
  }
}

async function handleRating(req: Request, deps: Deps) {
  const ip = await gatewayRequest(req, deps);
  const rl = await settingRateLimit(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS);
  await takeRateLimit(deps, `rating:${ip}`, rl.intervalMs, rl.burst);
  await checkBlocks(deps, { ip });
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json") {
    const { ratings, details } = verifyBatch(await readBody(req, 360 * 1024));
    const args = [sqlArg.jsonb(details), sqlArg.inet(ip)];
    const result = ratings
      ? await deps.db.call<{ items: unknown[] }>("record_rating_batch", [sqlArg.jsonb(ratings), ...args])
      : await deps.db.call<{ items: unknown[] }>("record_rating_details", args);
    if (isRefusal(result)) throw refusalError(result);
    return jsonResponse(200, { items: result.items });
  }
  const parts = parseMultipart(await readBody(req, LIMIT + 8192), req.headers.get("content-type"), PARTS);
  const bytes = parts.get("rating.json")!;
  const signature = parts.get("rating.json.sig")!;
  // record_rating checks target and signer blocks under the admission lock.
  verifyRating(bytes, signature);
  const r = await deps.db.call<{ http_status: number; id: string; revision: number; accepted_at: string }>(
    "record_rating",
    [sqlArg.bytea(bytes), sqlArg.bytea(signature), sqlArg.inet(ip)],
  );
  if (isRefusal(r)) throw refusalError(r);
  return jsonResponse(r.http_status, { id: r.id, revision: r.revision, accepted_at: r.accepted_at });
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleRating(req, getDeps()));
}
