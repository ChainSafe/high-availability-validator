import {PgNotice, PgPool, PgQueryable, PostgresSlashingStoreOptions, tableName} from "../../util/postgres.js";
import {assertStoreKey, toBytes} from "../../util/storeKey.js";
import {ISlashingStore, StoreRead, Version} from "../interface.js";

export type {PgPool, PgSession, PostgresSlashingStoreOptions} from "../../util/postgres.js";

const DEFAULT_TABLE = "slashing_records";
const VERSION_REGEX = /^[1-9][0-9]*$/;

/** DDL for the records table. `COLLATE "C"`: keys compare by byte value, as the other backends. */
export function postgresSlashingSchemaSql(table?: string): string {
  return [
    `CREATE TABLE IF NOT EXISTS ${tableName(table, DEFAULT_TABLE)} (`,
    `  key text COLLATE "C" PRIMARY KEY,`,
    "  value bytea NOT NULL,",
    "  version bigint NOT NULL",
    ");",
  ].join("\n");
}

/**
 * One row per key. Version = a counter column, incremented by every successful CAS.
 *
 * `get` reasserts an existing row without changing its value/version, then waits for a durable commit.
 * A SELECT alone can expose a locally committed reservation whose synchronous replication wait was
 * cancelled. Reasserting it ensures identical re-signs cannot bypass replication durability.
 *
 * `put` is one statement: `INSERT ... ON CONFLICT DO NOTHING` to create, `UPDATE ... WHERE version = $n`
 * to replace. Results leave the adapter only after COMMIT, with synchronous_commit=on and no warnings.
 * Requires protected synchronous standby configuration, safe promotion and fencing outside this class.
 */
export class PostgresSlashingStore implements ISlashingStore {
  private readonly db: PgPool;
  private readonly sql: {get: string; insert: string; update: string};

  constructor(opts: PostgresSlashingStoreOptions) {
    this.db = opts.db;
    const table = tableName(opts.table, DEFAULT_TABLE);
    this.sql = {
      get: [
        `WITH r AS (UPDATE ${table} SET value = value WHERE key = $1 RETURNING value, version)`,
        "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now_ms,",
        "  pg_is_in_recovery() AS in_recovery, r.value, r.version::text AS version",
        "FROM (SELECT 1) AS one LEFT JOIN r ON true",
      ].join("\n"),
      insert: `INSERT INTO ${table} (key, value, version) VALUES ($1, $2, 1) ON CONFLICT (key) DO NOTHING RETURNING version::text AS version`,
      update: `UPDATE ${table} SET value = $2, version = version + 1 WHERE key = $1 AND version = $3::bigint RETURNING version::text AS version`,
    };
  }

  async get(key: string): Promise<StoreRead> {
    assertStoreKey(key);
    const {rows} = await this.durableQuery(this.sql.get, [key]);
    if (rows.length !== 1) throw new Error(`Postgres get returned ${rows.length} rows`);
    const row = rows[0] as {now_ms: unknown; in_recovery: unknown; value: Uint8Array | null; version: string | null};
    if (row.in_recovery !== false)
      throw new Error("Postgres server is a standby; the slashing store needs the primary");
    const serverTimeMs = Number(row.now_ms);
    if (!Number.isFinite(serverTimeMs)) throw new Error("Postgres returned no valid server time");
    if (row.value === null || row.version === null) return {record: null, serverTimeMs};
    return {record: {value: toBytes(row.value), version: row.version}, serverTimeMs};
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    assertStoreKey(key);
    if (expected !== null && !VERSION_REGEX.test(expected)) {
      throw new Error(`Invalid version token: ${JSON.stringify(expected)}`);
    }
    const bytes = Buffer.from(value);
    const {rows} =
      expected === null
        ? await this.durableQuery(this.sql.insert, [key, bytes])
        : await this.durableQuery(this.sql.update, [key, bytes, expected]);
    if (rows.length === 0) return null;
    return String((rows[0] as {version: string}).version);
  }

  private async durableQuery(text: string, values: unknown[]): ReturnType<PgQueryable["query"]> {
    const client = await this.db.connect();
    let failure: Error | undefined;
    const onNotice = (notice: PgNotice): void => {
      // Cancellation during synchronous COMMIT is a WARNING, not necessarily a rejected query.
      // Reject every notice rather than matching localized server text or assuming a SQLSTATE.
      failure ??= new Error(`Postgres durability warning: ${notice.message ?? "server notice"}`);
    };
    const onError = (error: Error): void => {
      failure ??= error;
    };
    client.on("notice", onNotice);
    client.on("error", onError);
    const query: PgQueryable["query"] = async (sql, parameters) => {
      if (failure) throw failure;
      const result = await client.query(sql, parameters);
      if (failure) throw failure;
      return result;
    };
    try {
      await query("BEGIN ISOLATION LEVEL READ COMMITTED");
      const {rows} = await query(
        [
          "SELECT set_config('synchronous_commit', 'on', true) AS synchronous_commit,",
          "  set_config('client_min_messages', 'warning', true),",
          "  current_setting('synchronous_standby_names') AS standby_names,",
          "  current_setting('fsync') AS fsync, current_setting('full_page_writes') AS full_page_writes",
        ].join("\n")
      );
      const settings = rows[0];
      if (
        rows.length !== 1 ||
        settings.synchronous_commit !== "on" ||
        typeof settings.standby_names !== "string" ||
        settings.standby_names.trim() === "" ||
        settings.fsync !== "on" ||
        settings.full_page_writes !== "on"
      ) {
        throw new Error("Postgres slashing store requires durable synchronous replication");
      }
      const result = await query(text, values);
      await query("COMMIT");
      return result;
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error(String(error));
      throw failure;
    } finally {
      // Destroy on ambiguity. Disconnect rolls back an open transaction; a locally committed row
      // may survive, but a later get must durably reassert it before another signer can use it.
      client.release(failure);
      client.removeListener("notice", onNotice);
      client.removeListener("error", onError);
    }
  }
}
