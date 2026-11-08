/**
 * Database client for the contract in docs/data.md: every call is one
 * transaction `BEGIN; SET LOCAL ROLE service_role; SELECT
 * sciscape_private.<fn>(...); COMMIT;` over SUPABASE_DB_URL. Arguments are
 * sent as text with explicit casts, which works with the transaction pooler
 * (no prepared statements).
 */
import postgres from "npm:postgres@3.4.9";
import { ApiError, defaultLogger, type Logger } from "./http.ts";

export type SqlType =
  | "text"
  | "uuid"
  | "bytea"
  | "jsonb"
  | "inet"
  | "integer"
  | "bigint"
  | "numeric"
  | "boolean"
  | "timestamptz"
  | "interval"
  | "text[]"
  | "bigint[]";

export interface SqlArg {
  readonly type: SqlType;
  readonly value: unknown;
}

const a = (type: SqlType) => (value: unknown): SqlArg => ({ type, value });

/** Typed argument constructors: `sqlArg.text("x")`, `sqlArg.bytea(bytes)`, ... */
export const sqlArg = {
  text: a("text"),
  uuid: a("uuid"),
  bytea: a("bytea"),
  jsonb: a("jsonb"),
  inet: a("inet"),
  integer: a("integer"),
  bigint: a("bigint"),
  numeric: a("numeric"),
  boolean: a("boolean"),
  timestamptz: a("timestamptz"),
  interval: a("interval"),
  textArray: a("text[]"),
  bigintArray: a("bigint[]"),
};

function hex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function arrayLiteral(values: readonly unknown[]): string {
  return `{${
    values.map((v) => {
      if (v === null || v === undefined) return "NULL";
      return `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }).join(",")
  }}`;
}

/** Serialize one argument to its PostgreSQL text input form. */
export function serializeArg(arg: SqlArg): string | null {
  const v = arg.value;
  if (v === null || v === undefined) return null;
  switch (arg.type) {
    case "bytea":
      if (!(v instanceof Uint8Array)) throw new TypeError("bytea argument must be a Uint8Array");
      return `\\x${hex(v)}`;
    case "jsonb":
      return JSON.stringify(v);
    case "text[]":
    case "bigint[]":
      if (!Array.isArray(v)) throw new TypeError("array argument must be an array");
      return arrayLiteral(v);
    case "timestamptz":
      return v instanceof Date ? v.toISOString() : String(v);
    default:
      return String(v);
  }
}

export interface Db {
  /** `SELECT sciscape_private.fn(args)`: the scalar result. */
  call<T = unknown>(fn: string, args?: readonly SqlArg[]): Promise<T>;
  /** `SELECT * FROM sciscape_private.fn(args)`: all rows. */
  rows<T = Record<string, unknown>>(fn: string, args?: readonly SqlArg[]): Promise<T[]>;
}

/** Contract functions return jsonb with this shape on refusal. */
export interface DbRefusal {
  ok: false;
  http_status: number;
  reason?: string;
  error: { code: string; message: string; retryable: boolean };
}

export function isRefusal(value: unknown): value is DbRefusal {
  return typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false &&
    typeof (value as { error?: unknown }).error === "object";
}

/** Throw the API error a contract refusal describes. */
export function refusalError(r: DbRefusal, retryAfterSeconds?: number): ApiError {
  return new ApiError(r.http_status, r.error.code, r.error.message, r.error.retryable, {
    ...(r.reason ? { reason: r.reason } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  });
}

const FN_NAME = /^[a-z][a-z0-9_]*$/;

function buildQuery(fn: string, args: readonly SqlArg[], asRows: boolean): { text: string; params: (string | null)[] } {
  if (!FN_NAME.test(fn)) throw new TypeError("invalid function name");
  // Parameters are declared text and converted server-side, so the driver never
  // re-serializes them by inferred type (it would hex-encode a bytea string again).
  const placeholders = args.map((arg, i) => `$${i + 1}::text::${arg.type}`).join(", ");
  const call = `sciscape_private.${fn}(${placeholders})`;
  return {
    text: asRows ? `select * from ${call}` : `select ${call} as result`,
    params: args.map(serializeArg),
  };
}

/** Map a driver error to an API error without exposing SQL details. */
export function mapDbError(error: unknown, fn: string, log: Logger = defaultLogger): ApiError {
  const code = (error as { code?: unknown })?.code;
  const sqlstate = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  log.error("db_error", { fn, sqlstate: sqlstate ?? null, kind: sqlstate ? "sql" : "connection" });
  if (!sqlstate) return new ApiError(503, "service_unavailable", "Database is temporarily unavailable", true);
  if (
    sqlstate.startsWith("08") || sqlstate.startsWith("53") || sqlstate.startsWith("57") ||
    sqlstate === "40001" || sqlstate === "40P01" || sqlstate === "55P03"
  ) {
    return new ApiError(503, "service_unavailable", "Database is temporarily unavailable", true);
  }
  return new ApiError(500, "internal_error", "Internal error", false);
}

function plain(value: unknown): unknown {
  // Drivers may return Buffer for bytea; expose plain Uint8Array.
  if (value instanceof Uint8Array && value.constructor !== Uint8Array) return new Uint8Array(value);
  return value;
}

export interface PostgresDbOptions {
  readonly max?: number;
  readonly statementTimeoutMs?: number;
  readonly log?: Logger;
}

type Sql = ReturnType<typeof postgres>;

/** A Db over postgres.js. One pool per isolate; close with `end()` in tests. */
export function createPostgresDb(url: string, opts: PostgresDbOptions = {}): Db & { end(): Promise<void> } {
  const sql: Sql = postgres(url, {
    max: opts.max ?? 3,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { application_name: "sciscape-edge" },
  });
  const timeout = Math.max(1000, Math.floor(opts.statementTimeoutMs ?? 20_000));
  const log = opts.log ?? defaultLogger;

  async function run(fn: string, args: readonly SqlArg[], asRows: boolean): Promise<Record<string, unknown>[]> {
    const q = buildQuery(fn, args, asRows);
    try {
      const result = await sql.begin(async (tx) => {
        await tx.unsafe("set local role service_role");
        await tx.unsafe(`set local statement_timeout = ${timeout}`);
        return await tx.unsafe(q.text, q.params as never[]);
      });
      return Array.from(result as unknown as Record<string, unknown>[]);
    } catch (error) {
      throw mapDbError(error, fn, log);
    }
  }

  return {
    async call<T>(fn: string, args: readonly SqlArg[] = []): Promise<T> {
      const rows = await run(fn, args, false);
      return plain(rows[0]?.result ?? null) as T;
    },
    async rows<T>(fn: string, args: readonly SqlArg[] = []): Promise<T[]> {
      const rows = await run(fn, args, true);
      return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))) as T[];
    },
    end: () => sql.end({ timeout: 5 }),
  };
}

let sharedDb: (Db & { end(): Promise<void> }) | undefined;

/** The isolate-wide Db for SUPABASE_DB_URL. */
export function productionDb(): Db {
  if (!sharedDb) {
    const url = Deno.env.get("SUPABASE_DB_URL");
    if (!url) throw new ApiError(503, "service_unavailable", "Service is not configured", true);
    sharedDb = createPostgresDb(url);
  }
  return sharedDb;
}

/** Cached `setting(key)` reads (60 s) to avoid one round trip per request. */
export class SettingsCache {
  #cache = new Map<string, { value: unknown; at: number }>();
  constructor(private readonly db: Db, private readonly ttlMs = 60_000) {}

  async get<T>(key: string): Promise<T | null> {
    const hit = this.#cache.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.value as T | null;
    const value = await this.db.call<T | null>("setting", [sqlArg.text(key)]);
    this.#cache.set(key, { value, at: Date.now() });
    return value;
  }
}
