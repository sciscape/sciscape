import type postgres from "postgres";
import { Database } from "./store.js";
import { SafeTransport } from "./transport.js";
import { acquire } from "./timestamps.js";
export async function runJob(
  sql: postgres.Sql,
): Promise<{ processed: boolean; state?: string }> {
  const token = crypto.randomUUID();
  const jobs = await sql.begin(async (tx) => {
    const slot =
      await tx`insert into sciscape_private.rate_limits(bucket,next_allowed) values('tsa:shared-egress',clock_timestamp()+interval '1 second') on conflict(bucket) do update set next_allowed=excluded.next_allowed where sciscape_private.rate_limits.next_allowed<=clock_timestamp() returning bucket`;
    if (!slot.length) return [];
    return tx`update sciscape_private.jobs set state='running',owner=${token}::uuid,lease_until=clock_timestamp()+interval '150 seconds',attempts=attempts+1 where id=(select id from sciscape_private.jobs where kind='timestamp' and ((state='pending' and next_attempt<=now()) or (state='running' and lease_until<now())) order by id for update skip locked limit 1) returning id,input,attempts`;
  });
  if (!jobs.length) return { processed: false };
  const job = jobs[0] as {
    id: number;
    input: { id: string };
    attempts: number;
  };
  try {
    await acquire(new Database(sql), new SafeTransport(), job.input.id);
    await sql`update sciscape_private.jobs set state='complete',completed_at=clock_timestamp(),owner=null,lease_until=null where id=${job.id} and owner=${token}::uuid`;
    return { processed: true, state: "complete" };
  } catch {
    const delay = Math.min(3600, 2 ** Math.min(job.attempts, 12));
    await sql`update sciscape_private.jobs set state='pending',next_attempt=clock_timestamp()+${delay}*interval '1 second',owner=null,lease_until=null where id=${job.id} and owner=${token}::uuid`;
    return { processed: true, state: "retry_scheduled" };
  }
}
