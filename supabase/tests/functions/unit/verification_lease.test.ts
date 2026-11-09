import { assert, assertEquals, assertThrows } from "@std/assert";
import type { Db } from "../../../functions/_shared/db.ts";
import { ApiError } from "../../../functions/_shared/http.ts";
import { verificationLease } from "../../../functions/_shared/verification-lease.ts";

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
  Deno.test(`lease aborts on ${failure} renewal; stop awaits pending renewal`, async () => {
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
    if (finish) finish(true);
    await lease.stop();
    assert(lease.signal.aborted, "a late successful renewal cannot restore lost ownership");
  });
}
