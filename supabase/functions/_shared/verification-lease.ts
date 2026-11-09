import { type Db, sqlArg } from "./db.ts";
import { ApiError } from "./http.ts";

/** Renewable lease; the database also fences record_submission by owner token.
 * A failed/hung renewal aborts retrieval. A dead isolate stops renewing, so a
 * retry can take over after the short lease instead of waiting three minutes.
 */
export function verificationLease(db: Db, id: string, token: string, ttlSeconds: number) {
  const controller = new AbortController();
  const lost = () =>
    controller.abort(
      new ApiError(409, "verification_lock_lost", "Verification lease lost; retry submission", true, {
        retryAfterSeconds: 1,
      }),
    );
  const ttlMs = ttlSeconds * 1000;
  let stopped = false;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline = setTimeout(lost, ttlMs);
  const schedule = () => {
    timer = setTimeout(() => {
      pending = renew();
    }, Math.min(1000, ttlMs / 3));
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
      if (!ok) lost();
      if (stopped || controller.signal.aborted) return;
      clearTimeout(deadline);
      deadline = setTimeout(lost, Math.max(0, ttlMs - (performance.now() - started)));
      schedule();
    } catch {
      lost();
    }
  };
  schedule();
  return {
    signal: controller.signal,
    check() {
      controller.signal.throwIfAborted();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      await pending;
    },
  };
}
