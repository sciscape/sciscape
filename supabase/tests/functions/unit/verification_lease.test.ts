import { assert, assertEquals, assertThrows } from "@std/assert";
import type { Db } from "../../../functions/_shared/db.ts";
import { ApiError } from "../../../functions/_shared/http.ts";
import {
  checkVerificationSignal,
  releaseVerificationLease,
  verificationLease,
} from "../../../functions/_shared/verification-lease.ts";

function mockDb(renew: () => Promise<boolean>): Db {
  return {
    call: async <T>(name: string) => {
      assertEquals(name, "renew_verification_lock");
      return await renew() as T;
    },
    rows: () => Promise.resolve([]),
  };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.test("a fixed lease expires without sending any renewal", async () => {
  let calls = 0;
  const lease = verificationLease(
    mockDb(() => {
      calls++;
      return Promise.resolve(true);
    }),
    "id",
    "token",
    0.03,
    performance.now(),
    false,
  );
  await new Promise<void>((resolve) => lease.signal.addEventListener("abort", () => resolve(), { once: true }));
  assertThrows(() => lease.check(), ApiError);
  lease.stop();
  assertEquals(calls, 0);
});

Deno.test("lease renews beyond its original expiry and stops all timers", async () => {
  let calls = 0;
  const lease = verificationLease(
    mockDb(() => {
      calls++;
      return Promise.resolve(true);
    }),
    "id",
    "token",
    1,
  );
  try {
    await delay(1200);
    assert(calls >= 2);
    lease.check();
  } finally {
    await lease.stop();
  }
  const stoppedAt = calls;
  await delay(400);
  assertEquals(calls, stoppedAt);
});

for (const failure of ["lost", "error", "hung"]) {
  Deno.test(`lease aborts on ${failure} renewal; cleanup never waits for a hung call`, async () => {
    let finish: ((value: boolean) => void) | undefined;
    const lease = verificationLease(
      mockDb(() => {
        if (failure === "error") return Promise.reject(new Error("database unavailable"));
        if (failure === "hung") {
          return new Promise((resolve) => {
            finish = resolve;
          });
        }
        return Promise.resolve(false);
      }),
      "id",
      "token",
      1,
    );
    await new Promise<void>((resolve) => lease.signal.addEventListener("abort", () => resolve(), { once: true }));
    assertThrows(() => lease.check(), ApiError, "Verification lease lost");
    lease.stop(); // Must finish even though the hung renewal is still unresolved.
    if (finish) finish(true);
    await delay(0);
    assert(lease.signal.aborted, "a late successful renewal cannot restore lost ownership");
  });
}

Deno.test("one transient renewal error retries without prematurely losing the lease", async () => {
  let calls = 0;
  const lease = verificationLease(
    mockDb(() => {
      calls++;
      return calls === 1 ? Promise.reject(new Error("transient")) : Promise.resolve(true);
    }),
    "id",
    "token",
    1,
  );
  try {
    await delay(1200);
    assert(calls >= 2);
    lease.check();
  } finally {
    lease.stop();
  }
});

Deno.test("acquire round-trip time counts against the initial lease", () => {
  let calls = 0;
  const lease = verificationLease(
    mockDb(() => {
      calls++;
      return Promise.resolve(true);
    }),
    "id",
    "token",
    1,
    performance.now() - 1200,
  );
  assertThrows(() => lease.check(), ApiError);
  lease.stop();
  assertEquals(calls, 0);
});

Deno.test("verification timeouts are retryable and cleanup is bounded even if release hangs", async () => {
  const timeout = AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
  const error = assertThrows(() => checkVerificationSignal(timeout), ApiError);
  assertEquals(error.code, "verification_timeout");
  assertEquals(error.retryable, true);
  const db: Db = { call: () => new Promise(() => {}), rows: () => Promise.resolve([]) };
  await releaseVerificationLease(db, "id", "token");
});
