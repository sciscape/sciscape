import { type Db, sqlArg } from "./db.ts";
import { ApiError } from "./http.ts";

/** Track the local deadline for a fixed or renewable lease. The database also
 * fences record_submission by owner token. A failed or hung renewal cannot
 * extend the local deadline without confirmation from the database.
 */
export function verificationLease(
  db: Db,
  id: string,
  token: string,
  ttlSeconds: number,
  acquiredAt = performance.now(),
  renewable = true,
) {
  const controller = new AbortController();
  const lost = () =>
    controller.abort(
      new ApiError(409, "verification_lock_lost", "Verification lease lost; retry submission", true, {
        retryAfterSeconds: 1,
      }),
    );
  const ttlMs = ttlSeconds * 1000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remaining = ttlMs - (performance.now() - acquiredAt);
  let deadline = setTimeout(lost, Math.max(0, remaining));
  if (remaining <= 0) lost();
  const schedule = () => {
    if (stopped || controller.signal.aborted) return;
    timer = setTimeout(() => {
      void renew();
    }, Math.min(10_000, ttlMs / 3));
  };
  const renew = async () => {
    // Start the watchdog at dispatch, not response time: DB/network delay must
    // never make our local lease outlive the lease granted by the database.
    const started = performance.now();
    try {
      const ok = await db.call<boolean>("renew_verification_lock", [
        sqlArg.text(id),
        sqlArg.uuid(token),
        sqlArg.integer(ttlSeconds),
      ]);
      if (stopped) return;
      if (!ok) lost();
      if (stopped || controller.signal.aborted) return;
      clearTimeout(deadline);
      deadline = setTimeout(lost, Math.max(0, ttlMs - (performance.now() - started)));
      schedule();
    } catch {
      // A transient transport error does not prove ownership was lost. Retry
      // within the existing deadline; never extend it without a confirmed renewal.
      schedule();
    }
  };
  if (renewable) schedule();
  return {
    signal: controller.signal,
    check() {
      controller.signal.throwIfAborted();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      // Do not await a stuck DB call. A late result cannot reschedule; database
      // token/expiry checks prevent renewal after release, expiry, or takeover.
    },
  };
}

export function checkVerificationSignal(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof ApiError) throw signal.reason;
  throw new ApiError(503, "verification_timeout", "Verification timed out; retry submission", true, {
    retryAfterSeconds: 1,
  });
}

/** Cleanup is best effort and must not hold a result behind a stuck database. */
export async function releaseVerificationLease(db: Db, id: string, token: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      db.call("release_verification_lock", [sqlArg.text(id), sqlArg.uuid(token)]).catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 250);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
