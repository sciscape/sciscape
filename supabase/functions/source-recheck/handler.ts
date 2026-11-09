/**
 * Scheduled worker: recheck registered locations (`source_recheck` jobs from
 * mirror-failure reports and `schedule_source_rechecks`). Each job repeats the
 * SCI §6.1 and §6.4 checks for one descriptor and records the server status
 * with `record_location_check`. Blocked sources are not contacted. Jobs with a
 * `key_x` instead check that a lapsed claim is still hosted.
 */
import type { Deps } from "../_shared/config.ts";
import { isRefusal, sqlArg } from "../_shared/db.ts";
import { checkBlocks, cronRequest } from "../_shared/guards.ts";
import { ApiError, jsonResponse, serveJson } from "../_shared/http.ts";
import { LIMITS } from "../_shared/policy.ts";
import {
  checkClaim,
  claimGone,
  completeCheck,
  type LocationStatus,
  openOne,
  PublicationRejected,
} from "../_shared/retrieval.ts";
import { type Account, isDigest } from "../_shared/sci.ts";

export interface WorkerOptions {
  readonly budgetMs?: number;
  readonly maxJobs?: number;
}

interface Job {
  id: string;
  input: { publication_id?: string; descriptor?: string; key_x?: string; account?: Account; expires?: string };
  lease_token: string;
}

async function check(deps: Deps, id: string, descriptor: string): Promise<{ status: LocationStatus; detail?: string }> {
  const signal = AbortSignal.timeout(LIMITS.verificationTimeoutMs);
  try {
    const opened = await openOne(descriptor, id, deps.fetch, signal);
    if ("failure" in opened) return opened.failure;
    const c = await completeCheck(opened.pub, opened.tracker);
    return c.ok ? { status: "ok" } : c.failure;
  } catch (error) {
    if (error instanceof PublicationRejected) return { status: "invalid", detail: error.issue.code };
    throw error;
  }
}

async function processClaimJob(deps: Deps, job: Job, x: string): Promise<string> {
  const { account, expires } = job.input as { account: Account; expires: string };
  const signal = AbortSignal.timeout(LIMITS.verificationTimeoutMs);
  // Checked as of just before expiry, so that expiry itself is not a failure.
  const r = await checkClaim(account, x, deps, signal, new Date(Date.parse(expires) - 1000));
  const gone = claimGone(r);
  if (gone) {
    await deps.db.call("record_account_check_failure", [
      sqlArg.text(x),
      sqlArg.text(account.type),
      sqlArg.text(account.id),
      sqlArg.timestamptz(deps.now()),
    ]);
  }
  await deps.db.call("complete_job", [sqlArg.bigint(job.id), sqlArg.uuid(job.lease_token), sqlArg.jsonb({ gone })]);
  deps.log.info("claim_rechecked", { gone });
  return gone ? "claim_gone" : "claim_ok";
}

async function processJob(deps: Deps, job: Job): Promise<string> {
  if (typeof job.input.key_x === "string") return await processClaimJob(deps, job, job.input.key_x);
  const { publication_id: id, descriptor } = job.input;
  const done = (result: unknown) =>
    deps.db.call("complete_job", [sqlArg.bigint(job.id), sqlArg.uuid(job.lease_token), sqlArg.jsonb(result)]);
  if (typeof id !== "string" || !isDigest(id) || typeof descriptor !== "string") {
    await deps.db.call("fail_job", [
      sqlArg.bigint(job.id),
      sqlArg.uuid(job.lease_token),
      sqlArg.text("malformed job input"),
      sqlArg.boolean(false),
      sqlArg.integer(null),
    ]);
    return "failed";
  }
  try {
    await checkBlocks(deps, { descriptors: [descriptor] });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      await done({ skipped: "source_blocked" });
      return "skipped";
    }
    throw error;
  }
  const result = await check(deps, id, descriptor);
  const r = await deps.db.call("record_location_check", [
    sqlArg.text(id),
    sqlArg.text(descriptor),
    sqlArg.text(result.status),
    sqlArg.text(result.detail ?? null),
    sqlArg.timestamptz(deps.now()),
  ]);
  if (isRefusal(r)) {
    await done({ skipped: "not_registered" });
    return "skipped";
  }
  await done({ status: result.status });
  deps.log.info("source_rechecked", { status: result.status });
  return result.status;
}

export async function runSourceRechecks(deps: Deps, opts: WorkerOptions = {}): Promise<Record<string, number>> {
  const deadline = Date.now() + (opts.budgetMs ?? 40_000);
  const counts: Record<string, number> = { claimed: 0 };
  while (Date.now() < deadline && counts.claimed < (opts.maxJobs ?? 20)) {
    const jobs = await deps.db.rows<Job>("claim_jobs", [
      sqlArg.text("source_recheck"),
      sqlArg.integer(1),
      sqlArg.integer(Math.ceil(LIMITS.verificationTimeoutMs / 1000) + 30),
    ]);
    if (jobs.length === 0) break;
    counts.claimed++;
    let outcome: string;
    try {
      outcome = await processJob(deps, jobs[0]);
    } catch (error) {
      deps.log.error("source_recheck_error", {
        job: jobs[0].id,
        status: error instanceof ApiError ? error.status : null,
      });
      outcome = "error";
    }
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  return counts;
}

export function createHandler(getDeps: () => Deps, opts: WorkerOptions = {}): (req: Request) => Promise<Response> {
  return serveJson(async (req) => {
    const deps = getDeps();
    await cronRequest(req, deps);
    return jsonResponse(200, await runSourceRechecks(deps, opts));
  });
}
