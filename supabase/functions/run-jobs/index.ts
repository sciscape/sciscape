import { retrieve } from "../_shared/publications.ts";
import type postgres from "postgres";
import { Database } from "../_shared/store.ts";
import { acquire } from "../_shared/timestamps.ts";
import { SafeTransport, type Transport } from "../_shared/transport.ts";
export async function runJob(
  sql: postgres.Sql,
  transport: Transport = new SafeTransport(),
): Promise<{ processed: boolean; state?: string }> {
  const token = crypto.randomUUID();
  const jobs = await sql.begin(async (tx) => {
    const slot =
      await tx`insert into sciscape_private.rate_limits(bucket,next_allowed) values('tsa:shared-egress',clock_timestamp()+interval '1 second') on conflict(bucket) do update set next_allowed=excluded.next_allowed where sciscape_private.rate_limits.next_allowed<=clock_timestamp() returning bucket`;
    if (!slot.length) return [];
    return tx`update sciscape_private.jobs set state='running',owner=${token}::uuid,lease_until=clock_timestamp()+interval '150 seconds',attempts=attempts+1 where id=(select id from sciscape_private.jobs where kind in ('timestamp','mirror_recheck') and ((state='pending' and next_attempt<=now()) or (state='running' and lease_until<now())) order by id for update skip locked limit 1) returning id,kind,input,attempts`;
  });
  if (!jobs.length) return { processed: false };
  const job = jobs[0] as {
    id: number;
    kind: string;
    input: { id: string; descriptor?: string };
    attempts: number;
  };
  try {
    if (job.kind === "timestamp")
      await acquire(new Database(sql), transport, job.input.id);
    else {
      await retrieve(transport, job.input.descriptor!, job.input.id);
      await sql`update sciscape_private.locations set retrieval_status='available',checked_at=clock_timestamp(),verified_at=clock_timestamp() where publication_id=${job.input.id} and descriptor=${job.input.descriptor!} and retrieval_status<>'blocked' and exists(select 1 from sciscape_private.jobs where id=${job.id} and owner=${token}::uuid and lease_until>clock_timestamp())`;
    }
    await sql`update sciscape_private.jobs set state='complete',completed_at=clock_timestamp(),owner=null,lease_until=null where id=${job.id} and owner=${token}::uuid`;
    return { processed: true, state: "complete" };
  } catch {
    if (job.kind === "mirror_recheck")
      await sql`update sciscape_private.locations set retrieval_status='failed',checked_at=clock_timestamp() where publication_id=${job.input.id} and descriptor=${job.input.descriptor!} and retrieval_status<>'blocked' and exists(select 1 from sciscape_private.jobs where id=${job.id} and owner=${token}::uuid and lease_until>clock_timestamp())`;
    const delay = Math.min(3600, 2 ** Math.min(job.attempts, 12));
    await sql`update sciscape_private.jobs set state='pending',next_attempt=clock_timestamp()+${delay}*interval '1 second',owner=null,lease_until=null where id=${job.id} and owner=${token}::uuid`;
    return { processed: true, state: "retry_scheduled" };
  }
}
