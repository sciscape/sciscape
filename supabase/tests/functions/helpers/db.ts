/**
 * Throwaway databases cloned from the migrated template that
 * `supabase/tests/functions/run.sh` builds with the database test harness
 * (`supabase/tests/database/lib.sh`). Integration tests are skipped when
 * SCISCAPE_TEST_PG_ADMIN_URL is not set.
 */
import postgres from "npm:postgres@3.4.9";
import { createPostgresDb, type Db } from "../../../functions/_shared/db.ts";

export const ADMIN_URL = Deno.env.get("SCISCAPE_TEST_PG_ADMIN_URL");
export const TEMPLATE = Deno.env.get("SCISCAPE_TEST_PG_TEMPLATE") ?? "template_migrated";
export const SKIP_DB = !ADMIN_URL;

export interface TestDatabase {
  readonly url: string;
  /** Contract client (service_role per call), as the functions use it. */
  readonly db: Db;
  /** Superuser connection for assertions and operator actions. */
  readonly admin: ReturnType<typeof postgres>;
  close(): Promise<void>;
}

let counter = 0;

export async function createTestDatabase(): Promise<TestDatabase> {
  if (!ADMIN_URL) throw new Error("SCISCAPE_TEST_PG_ADMIN_URL is not set");
  const name = `fn_${Date.now().toString(36)}_${Deno.pid}_${counter++}`;
  const root = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await root.unsafe(`create database ${name} template ${TEMPLATE}`);
  await root.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const db = createPostgresDb(url.toString(), {
    max: 2,
    log: { error: (e, d) => Deno.env.get("SCISCAPE_TEST_LOG") && console.error(e, d), info: () => {} },
  });
  const admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  return {
    url: url.toString(),
    db,
    admin,
    async close() {
      await db.end();
      await admin.end();
      const r = postgres(ADMIN_URL!, { max: 1, onnotice: () => {} });
      await r.unsafe(`drop database if exists ${name} with (force)`);
      await r.end();
    },
  };
}
