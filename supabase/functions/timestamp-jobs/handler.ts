/**
 * Scheduled worker: SCI §6.5 timestamp acquisition for admitted publications
 * (DESIGN.md "Revocations and timestamps"). Claims `timestamp` jobs, paces TSA
 * requests globally through `rate_limit_take(<bucket>, 1000)` (FreeTSA allows
 * one request per second per IP), verifies each token under §6.8 against the
 * configured trust anchors (FreeTSA CA by default), retains it, and retries
 * transient failures with the job backoff. Admission never waits for this.
 *
 * The request carries no nonce: the token is bound to the signature by its
 * SHA-256 imprint, and a replayed token for the same imprint is still a valid
 * timestamp of that signature.
 */
import type { Deps } from "../_shared/config.ts";
import { sqlArg } from "../_shared/db.ts";
import { cronRequest } from "../_shared/guards.ts";
import { ApiError, jsonResponse, serveJson } from "../_shared/http.ts";
import { LIMITS } from "../_shared/policy.ts";
import { fromHex, sha256, sha256Hex, verifyTimestampFile } from "../_shared/sci.ts";
import { retainVerifiedProofs, trustOptions } from "../_shared/timestamps.ts";
import { encodeTimeStampReq } from "../_shared/tsa/request.ts";

interface Job {
  id: string;
  work_key: string;
  input: { publication_id?: string; signature_sha256?: string };
  attempts: number;
  lease_token: string;
}

interface TsaSettings {
  url: string;
  rate_limit_bucket: string;
  min_request_interval_ms: number;
}

const DEFAULT_TSA: TsaSettings = {
  url: "https://freetsa.org/tsr",
  rate_limit_bucket: "tsa:freetsa.org",
  min_request_interval_ms: 1000,
};

export interface WorkerOptions {
  /** Stop claiming new jobs after this many milliseconds (cron timeout is 55 s). */
  readonly budgetMs?: number;
  readonly maxJobs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

type Outcome = "succeeded" | "skipped" | "failed" | "released";

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function fail(deps: Deps, job: Job, error: string, retryable: boolean, retryAfter?: number): Promise<Outcome> {
  await deps.db.call("fail_job", [
    sqlArg.bigint(job.id),
    sqlArg.uuid(job.lease_token),
    sqlArg.text(error.slice(0, 500)),
    sqlArg.boolean(retryable),
    sqlArg.integer(retryAfter ?? null),
  ]);
  deps.log.info("timestamp_job_failed", { job: job.id, retryable, error: error.slice(0, 200) });
  return "failed";
}

async function complete(deps: Deps, job: Job, result: unknown): Promise<void> {
  await deps.db.call("complete_job", [sqlArg.bigint(job.id), sqlArg.uuid(job.lease_token), sqlArg.jsonb(result)]);
}

async function readLimited(res: Response, max: number): Promise<Uint8Array | null> {
  const buf = new Uint8Array(await res.arrayBuffer());
  return buf.length > max ? null : buf;
}

async function processJob(deps: Deps, job: Job, tsa: TsaSettings, deadline: number, sleep: WorkerOptions["sleep"]) {
  const pubId = job.input.publication_id;
  const sigHashHex = job.input.signature_sha256;
  const sigHash = typeof sigHashHex === "string" ? fromHex(sigHashHex) : null;
  if (typeof pubId !== "string" || !sigHash || sigHash.length !== 32) {
    return await fail(deps, job, "malformed job input", false);
  }
  const count = await deps.db.call<number>("timestamp_proof_count", [sqlArg.bytea(sigHash)]);
  if (count > 0) {
    await complete(deps, job, { status: "already_retained", retained_count: count });
    return "skipped";
  }
  const signature = await deps.db.call<Uint8Array | null>("publication_signature", [sqlArg.text(pubId)]);
  if (!signature || sha256Hex(signature) !== sigHashHex) {
    return await fail(deps, job, "admitted publication signature not found", false);
  }

  // Global pacing shared by every worker.
  for (;;) {
    const rl = await deps.db.call<{ allowed: boolean; retry_after_ms: number }>("rate_limit_take", [
      sqlArg.text(tsa.rate_limit_bucket),
      sqlArg.integer(tsa.min_request_interval_ms),
    ]);
    if (rl.allowed) break;
    if (rl.retry_after_ms <= 2000 && Date.now() + rl.retry_after_ms + LIMITS.tsaRequestTimeoutMs < deadline) {
      await (sleep ?? defaultSleep)(rl.retry_after_ms);
      continue;
    }
    await deps.db.call("release_job", [
      sqlArg.bigint(job.id),
      sqlArg.uuid(job.lease_token),
      sqlArg.numeric(Math.max(1, Math.ceil(rl.retry_after_ms / 1000))),
    ]);
    return "released";
  }

  const url = deps.config.tsaUrl ?? tsa.url;
  let res: Response;
  try {
    res = await deps.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/timestamp-query", accept: "application/timestamp-reply" },
      body: encodeTimeStampReq(sha256(signature)) as Uint8Array<ArrayBuffer>,
      redirect: "error",
      signal: AbortSignal.timeout(LIMITS.tsaRequestTimeoutMs),
    });
  } catch {
    return await fail(deps, job, "TSA request failed", true);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    const ra = Number(res.headers.get("retry-after"));
    const transient = res.status >= 500 || res.status === 429 || res.status === 408;
    return await fail(deps, job, `TSA HTTP ${res.status}`, transient, Number.isFinite(ra) && ra > 0 ? ra : undefined);
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readLimited(res, LIMITS.tsaResponseBytes);
  } catch {
    return await fail(deps, job, "TSA response read failed", true);
  }
  if (!bytes) return await fail(deps, job, "TSA response too large", true);

  const result = await verifyTimestampFile(bytes, signature, trustOptions(deps.config.timestampTrust, deps.now()));
  const proof = result.proofs[0];
  if (result.proofs.length !== 1 || result.framing !== "complete" || proof.result !== "verified") {
    const why = proof ? `${proof.result}${proof.issue ? ` (${proof.issue.code})` : ""}` : "malformed";
    return await fail(deps, job, `TSA token not verified: ${why}`, true);
  }
  const summary = await retainVerifiedProofs(deps, bytes, result, signature, "job");
  await complete(deps, job, {
    status: summary.results[0]?.retention ?? "retained",
    gen_time: proof.genTime ?? null,
    retained_count: summary.retained_count,
  });
  return "succeeded";
}

export async function runTimestampJobs(
  deps: Deps,
  opts: WorkerOptions = {},
): Promise<Record<Outcome | "claimed", number>> {
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? 45_000);
  const counts = { claimed: 0, succeeded: 0, skipped: 0, failed: 0, released: 0 };
  const tsa = { ...DEFAULT_TSA, ...((await deps.settings.get<Partial<TsaSettings>>("timestamp_authority")) ?? {}) };
  while (Date.now() < deadline && counts.claimed < (opts.maxJobs ?? 30)) {
    const jobs = await deps.db.rows<Job>("claim_jobs", [
      sqlArg.text("timestamp"),
      sqlArg.integer(1),
      sqlArg.integer(120),
    ]);
    if (jobs.length === 0) break;
    counts.claimed++;
    try {
      counts[await processJob(deps, jobs[0], tsa, deadline, opts.sleep)]++;
    } catch (error) {
      // Leave the lease to expire; the job is reclaimed later.
      deps.log.error("timestamp_job_error", {
        job: jobs[0].id,
        status: error instanceof ApiError ? error.status : null,
      });
      counts.failed++;
    }
    if (counts.released > 0) break; // pacing denied: let the next run continue
  }
  return counts;
}

export function createHandler(getDeps: () => Deps, opts: WorkerOptions = {}): (req: Request) => Promise<Response> {
  return serveJson(async (req) => {
    const deps = getDeps();
    await cronRequest(req, deps);
    return jsonResponse(200, await runTimestampJobs(deps, opts));
  });
}
