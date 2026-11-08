/** Request preconditions shared by the public submission functions. */
import type { Deps } from "./config.ts";
import { isRefusal, refusalError, sqlArg } from "./db.ts";
import { ApiError, clientIp, CRON_SECRET_HEADER, GATEWAY_SECRET_HEADER, requireSecret } from "./http.ts";
import type { Account } from "./sci.ts";

/** Authenticate the Worker and return the trusted client IP. */
export async function gatewayRequest(req: Request, deps: Deps): Promise<string> {
  await requireSecret(req, GATEWAY_SECRET_HEADER, deps.config.gatewaySecret);
  return clientIp(req);
}

/** Authenticate a Supabase Cron invocation. The gateway secret is not accepted. */
export async function cronRequest(req: Request, deps: Deps): Promise<void> {
  await requireSecret(req, CRON_SECRET_HEADER, deps.config.cronSecret);
}

/** Take one token or throw 429 with Retry-After. */
export async function takeRateLimit(deps: Deps, bucket: string, intervalMs: number): Promise<void> {
  const r = await deps.db.call<{ allowed: boolean; retry_after_ms: number }>("rate_limit_take", [
    sqlArg.text(bucket),
    sqlArg.integer(Math.max(1, Math.round(intervalMs))),
  ]);
  if (!r?.allowed) {
    throw new ApiError(429, "rate_limited", "Too many requests; retry later", true, {
      retryAfterSeconds: Math.ceil((r?.retry_after_ms ?? 1000) / 1000),
    });
  }
}

export interface BlockCheck {
  readonly id?: string;
  readonly ip?: string;
  readonly descriptors?: readonly string[];
  readonly account?: Account;
  readonly keyX?: string;
}

/** `check_request_blocks`; throws the 403 refusal, returns the permitted descriptors. */
export async function checkBlocks(deps: Deps, c: BlockCheck): Promise<string[]> {
  const r = await deps.db.call<{ ok: boolean; allowed_descriptors: string[] }>("check_request_blocks", [
    sqlArg.text(c.id ?? null),
    sqlArg.inet(c.ip ?? null),
    sqlArg.textArray(c.descriptors ?? []),
    sqlArg.jsonb(c.account ? { type: c.account.type, id: c.account.id } : null),
    sqlArg.text(c.keyX ?? null),
  ]);
  if (isRefusal(r)) throw refusalError(r);
  return r.allowed_descriptors ?? [];
}

/** Interval from a settings object such as `{"min_request_interval_ms": 1000}`. */
export async function settingInterval(deps: Deps, key: string, fallbackMs: number): Promise<number> {
  const s = await deps.settings.get<{ min_request_interval_ms?: number }>(key);
  const v = Number(s?.min_request_interval_ms);
  return Number.isFinite(v) && v >= 1 ? v : fallbackMs;
}
