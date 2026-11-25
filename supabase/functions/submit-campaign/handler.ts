/** Orchestrator-authored campaign snapshots, signed with an existing SCI key. */
import { isQualifyingAccount } from "../_shared/association.ts";
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingInterval, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, serveJson } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { DEFAULT_SUBMIT_INTERVAL_MS } from "../_shared/policy.ts";
import { checkClaim, claimGone } from "../_shared/retrieval.ts";
import {
  checkAccountMethod,
  checkText,
  isObject,
  JsonNumber,
  parseAccount,
  parseJsonBytes,
  parsePublicJwk,
  sha256Hex,
  verifyEd25519,
} from "../_shared/sci.ts";

import { verifyTree } from "./tree.ts";

const MAX_BYTES = 32 * 1024;
const RULES = {
  "campaign.json": { required: true, maxBytes: MAX_BYTES },
  "campaign.json.sig": { required: true, maxBytes: 64 },
  "account.json": { required: true, maxBytes: 1024 },
} as const;

export function verifyCampaign(bytes: Uint8Array, signature: Uint8Array) {
  try {
    if (bytes.length > MAX_BYTES) throw new Error("Campaign exceeds 32 KiB");
    const v = parseJsonBytes(bytes, { maxDepth: 8 });
    if (!isObject(v)) throw new Error("Campaign must be an object");
    const fields = [
      "schema",
      "public_key",
      "slug",
      "revision",
      "title",
      "question",
      "summary",
      "status",
      "publications",
    ];
    if (fields.some((k) => !v.has(k)) || [...v.keys()].some((k) => ![...fields, "main_result", "tree"].includes(k))) {
      throw new Error("Unexpected campaign fields");
    }
    if (v.get("schema") !== "sciscape-campaign/0.1") throw new Error("Unsupported campaign schema");
    const key = parsePublicJwk(v.get("public_key"));
    const slug = v.get("slug");
    if (typeof slug !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 64) {
      throw new Error("Invalid campaign slug");
    }
    const revision = v.get("revision");
    if (
      !(revision instanceof JsonNumber) || !revision.isCanonicalNonnegativeInteger() || revision.value < 1 ||
      revision.value > 2147483647
    ) {
      throw new Error("Revision must be an integer from 1 to 2147483647");
    }
    for (const [field, max] of [["title", 120], ["question", 600], ["summary", 2000]] as const) {
      const value = v.get(field);
      if (typeof value !== "string") throw new Error(`Invalid ${field}`);
      checkText(value, { controls: true, nonblank: true, maxCodePoints: max });
    }
    if (!["active", "paused", "completed", "archived"].includes(v.get("status") as string)) {
      throw new Error("Invalid status");
    }
    const publications = v.get("publications");
    if (
      !Array.isArray(publications) || publications.length > 50 || new Set(publications).size !== publications.length ||
      publications.some((p) => typeof p !== "string" || !/^sci:sha256:[0-9a-f]{64}$/.test(p))
    ) {
      throw new Error("Expected up to 50 unique SCI publication references");
    }
    if (v.has("main_result")) {
      const result = v.get("main_result");
      if (typeof result !== "string") throw new Error("Invalid main_result");
      checkText(result, { controls: true, nonblank: true, maxCodePoints: 240 });
    }
    if (v.has("tree")) verifyTree(v.get("tree"), publications);
    verifyEd25519(key.bytes, bytes, signature);
    return { keyX: key.jwk.x, id: sha256Hex(new TextEncoder().encode(`${key.jwk.x}:${slug}`)) };
  } catch (error) {
    throw new ApiError(
      422,
      "invalid_campaign",
      error instanceof Error ? error.message : "Campaign verification failed",
    );
  }
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson(async (req) => {
    const deps = getDeps();
    const ip = await gatewayRequest(req, deps);
    const interval = await settingInterval(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS);
    await takeRateLimit(deps, `campaign:${ip}`, interval);
    await checkBlocks(deps, { ip });
    const parts = parseMultipart(await readBody(req, MAX_BYTES + 8192), req.headers.get("content-type"), RULES);
    const bytes = parts.get("campaign.json")!;
    const signature = parts.get("campaign.json.sig")!;
    const campaign = verifyCampaign(bytes, signature);
    let account;
    try {
      account = parseAccount(parseJsonBytes(parts.get("account.json")!));
      checkAccountMethod(account);
      if (!isQualifyingAccount(account)) throw new Error("Ineligible account");
    } catch {
      throw new ApiError(
        400,
        "malformed_request",
        "account.json must name a registrable domain, GitHub account, or Hugging Face account",
      );
    }
    await checkBlocks(deps, { keyX: campaign.keyX, account });
    // Bound claim retrieval even when the same signed record is replayed from many IPs.
    await takeRateLimit(deps, `campaign-key:${campaign.keyX}`, interval);
    const claim = await checkClaim(account, campaign.keyX, deps, AbortSignal.timeout(120_000));
    if (claim.kind !== "verified") {
      if (claimGone(claim)) {
        await deps.db.call("record_account_check_failure", [
          sqlArg.text(campaign.keyX),
          sqlArg.text(account.type),
          sqlArg.text(account.id),
        ]);
      }
      if (claim.kind === "unavailable") {
        throw new ApiError(
          503,
          "source_unavailable",
          "Account claim unavailable. Retry the same signed campaign.",
          true,
        );
      }
      throw new ApiError(422, "no_qualifying_association", "A current verified account claim is required");
    }
    const evidence = await deps.db.call<{ claim_id: string | number }>(
      account.type === "domain" ? "record_account_claim" : "record_provider_claim",
      [sqlArg.bytea(claim.claim), sqlArg.bytea(claim.signature), sqlArg.timestamptz(deps.now())],
    );
    if (isRefusal(evidence)) throw refusalError(evidence);
    const r = await deps.db.call<
      { http_status: number; id: string; event_id: string; revision: number; created: boolean }
    >(
      "record_campaign",
      [sqlArg.bytea(bytes), sqlArg.bytea(signature), sqlArg.bigintArray([String(evidence.claim_id)]), sqlArg.inet(ip)],
    );
    if (isRefusal(r)) throw refusalError(r);
    return jsonResponse(r.http_status, {
      id: r.id,
      event_id: r.event_id,
      revision: r.revision,
      created: r.created,
      path: `/campaigns/${r.id}`,
    });
  });
}
