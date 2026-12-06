/** Signed Sciscape votes. Account claims are admission evidence, never vote fields. */
import { accountKey, isQualifyingAccount } from "../_shared/association.ts";
import type { Deps } from "../_shared/config.ts";
import { isRefusal, refusalError, sqlArg } from "../_shared/db.ts";
import { checkBlocks, gatewayRequest, settingRateLimit, takeRateLimit } from "../_shared/guards.ts";
import { ApiError, jsonResponse, readBody, serveJson } from "../_shared/http.ts";
import { parseMultipart } from "../_shared/multipart.ts";
import { CLAIM_RECHECK_AFTER_MS, DEFAULT_SUBMIT_INTERVAL_MS } from "../_shared/policy.ts";
import { checkClaim, claimGone } from "../_shared/retrieval.ts";
import {
  type Account,
  checkAccountMethod,
  checkText,
  isObject,
  JsonNumber,
  parseAccount,
  parseJsonBytes,
  parsePublicJwk,
  sha256Hex,
  toIssue,
  verifyEd25519,
} from "../_shared/sci.ts";

const MAX_BYTES = 16 * 1024;
const RECHECK_BACKOFF_MS = 60 * 60 * 1000;
const RULES = {
  "vote.json": { required: true, maxBytes: MAX_BYTES },
  "vote.json.sig": { required: true, maxBytes: 64 },
  "account.json": { required: false, maxBytes: 1024 },
} as const;

export function verifyVote(bytes: Uint8Array, signature: Uint8Array) {
  try {
    if (bytes.length > MAX_BYTES) throw new Error("Vote exceeds 16 KiB");
    const v = parseJsonBytes(bytes, { maxDepth: 8 });
    if (!isObject(v)) throw new Error("Vote must be an object");
    const allowed = ["schema", "public_key", "target", "value", "revision", "reason", "review"];
    if ([...v.keys()].some((k) => !allowed.includes(k))) throw new Error("Unknown vote field");
    if (v.get("schema") !== "sciscape-vote/0.1") throw new Error("Unsupported vote schema");
    const key = parsePublicJwk(v.get("public_key"));
    const target = v.get("target");
    if (typeof target !== "string" || !/^sci:sha256:[0-9a-f]{64}$/.test(target)) throw new Error("Invalid target");
    const value = v.get("value");
    if (!(value instanceof JsonNumber) || !["-1", "0", "1"].includes(value.raw)) throw new Error("Invalid value");
    const revision = v.get("revision");
    if (
      !(revision instanceof JsonNumber) || !revision.isCanonicalNonnegativeInteger() ||
      revision.value < 1 || revision.value > 2147483647
    ) throw new Error("Revision must be an integer from 1 to 2147483647");
    if (v.has("reason")) {
      const reason = v.get("reason");
      if (typeof reason !== "string") throw new Error("Invalid reason");
      checkText(reason, { controls: true, nonblank: true, maxCodePoints: 1000 });
    }
    if (
      v.has("review") &&
      (typeof v.get("review") !== "string" || !/^sci:sha256:[0-9a-f]{64}$/.test(v.get("review") as string))
    ) {
      throw new Error("Invalid review reference");
    }
    verifyEd25519(key.bytes, bytes, signature);
    return { id: sha256Hex(bytes), keyX: key.jwk.x, publicationId: target.slice(11), value: value.value };
  } catch (error) {
    throw new ApiError(
      422,
      "invalid_vote",
      `Vote failed verification: ${error instanceof Error ? error.message : toIssue(error).message}`,
    );
  }
}

interface ReusableClaim {
  claim_id: string | number;
  account: Account;
  checked_at: string;
}

/** Fixed-size rate bucket regardless of account identifier length. */
export function voteRecheckBucket(x: string, account: Account): string {
  return `vote-recheck:${x}:${sha256Hex(new TextEncoder().encode(accountKey(account)))}`;
}

async function qualifyingClaims(deps: Deps, x: string, publicationId: string, hint?: Account) {
  const reusable = await deps.db.call<ReusableClaim[]>("reusable_account_claims", [sqlArg.text(x)]) ?? [];
  const ids = new Set<string>();
  let providerUnavailable = false;
  const accounts = new Map<string, Account>();
  const fresh = new Set<string>();
  for (const c of reusable) {
    if (!isQualifyingAccount(c.account)) continue;
    const k = accountKey(c.account);
    if (deps.now().getTime() - Date.parse(c.checked_at) < CLAIM_RECHECK_AFTER_MS) {
      ids.add(String(c.claim_id));
      fresh.add(k);
    } else accounts.set(k, c.account);
  }
  const retained = await deps.db.call<Account[]>("vote_account_hints", [sqlArg.text(publicationId), sqlArg.text(x)]) ??
    [];
  // Recheck this opinion's retained accounts, including invalidated/expired claims.
  // The explicit discovery hint gets first priority within the fetch budget.
  const rechecks = new Map<string, Account>();
  for (const account of [...(hint ? [hint] : []), ...retained]) {
    if (isQualifyingAccount(account)) {
      const k = accountKey(account);
      rechecks.set(k, account);
      if (hint && k === accountKey(hint)) fresh.delete(k);
    }
  }
  for (const [k, account] of accounts) if (!rechecks.has(k)) rechecks.set(k, account);
  // A bounded budget, with a single optional discovery hint like publication submission.
  const signal = AbortSignal.timeout(120_000);
  for (const [k, account] of [...rechecks].filter(([k]) => !fresh.has(k)).slice(0, 16)) {
    if (!hint || k !== accountKey(hint)) {
      // Public signed bytes are replayable: bound background fetches across all IPs/papers.
      const permit = await deps.db.call<{ allowed: boolean }>("rate_limit_take", [
        sqlArg.text(voteRecheckBucket(x, account)),
        sqlArg.integer(RECHECK_BACKOFF_MS),
      ]);
      if (!permit?.allowed) continue;
    }
    const result = await checkClaim(account, x, deps, signal);
    if (result.kind === "verified") {
      const r = await deps.db.call<{ ok: boolean; claim_id: string | number }>(
        account.type === "domain" ? "record_account_claim" : "record_provider_claim",
        [
          sqlArg.bytea(result.claim),
          sqlArg.bytea(result.signature),
          sqlArg.timestamptz(deps.now()),
        ],
      );
      if (isRefusal(r)) throw refusalError(r);
      ids.add(String(r.claim_id));
    } else if (result.kind === "unavailable" && account.type !== "domain") {
      providerUnavailable = true;
    } else if (claimGone(result)) {
      await deps.db.call("record_account_check_failure", [
        sqlArg.text(x),
        sqlArg.text(account.type),
        sqlArg.text(account.id),
      ]);
    }
    if (signal.aborted) {
      if (ids.size) break; // Slow historical accounts cannot veto already verified evidence.
      throw new ApiError(503, "verification_timeout", "Claim verification timed out", true);
    }
    fresh.add(k);
  }
  return { ids: [...ids], providerUnavailable };
}

export async function handleVote(req: Request, deps: Deps): Promise<Response> {
  const ip = await gatewayRequest(req, deps);
  const rl = await settingRateLimit(deps, "submissions", DEFAULT_SUBMIT_INTERVAL_MS);
  await takeRateLimit(deps, `vote:${ip}`, rl.intervalMs, rl.burst);
  await checkBlocks(deps, { ip });
  const parts = parseMultipart(await readBody(req, MAX_BYTES + 8192), req.headers.get("content-type"), RULES);
  const bytes = parts.get("vote.json")!;
  const signature = parts.get("vote.json.sig")!;
  const vote = verifyVote(bytes, signature);
  let hint: Account | undefined;
  if (parts.has("account.json")) {
    try {
      hint = parseAccount(parseJsonBytes(parts.get("account.json")!));
      checkAccountMethod(hint);
      if (!isQualifyingAccount(hint)) throw new Error("Ineligible account");
    } catch {
      throw new ApiError(
        400,
        "malformed_request",
        "account.json must name a registrable domain, GitHub account, or Hugging Face account",
      );
    }
  }
  await checkBlocks(deps, { id: vote.publicationId, keyX: vote.keyX, ...(hint ? { account: hint } : {}) });
  // Withdrawals need no renewed affiliation; they cannot introduce a new voter.
  const claims = vote.value === 0
    ? { ids: [], providerUnavailable: false }
    : await qualifyingClaims(deps, vote.keyX, vote.publicationId, hint);
  const r = await deps.db.call<{ ok: boolean; http_status: number; id: string; revision: number; created: boolean }>(
    "record_vote",
    [
      sqlArg.bytea(bytes),
      sqlArg.bytea(signature),
      sqlArg.bigintArray(claims.ids),
      sqlArg.inet(ip),
    ],
  );
  if (isRefusal(r)) {
    if (r.error.code === "no_qualifying_association" && claims.providerUnavailable) {
      throw new ApiError(503, "source_unavailable", "Account provider unavailable. Retry the same signed vote.", true);
    }
    throw refusalError(r);
  }
  return jsonResponse(r.http_status, { id: r.id, revision: r.revision, created: r.created });
}

export function createHandler(getDeps: () => Deps): (req: Request) => Promise<Response> {
  return serveJson((req) => handleVote(req, getDeps()));
}
