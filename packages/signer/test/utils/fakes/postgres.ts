import {EventEmitter} from "node:events";
import {PgPool, PgQueryable, PgSession} from "../../../src/util/postgres.js";

/**
 * In-memory stand-in for a Postgres connection. It recognises the statements the stores send by
 * their shape and applies the documented semantics (create-only insert, versioned update, byte-ordered
 * names). It does not parse SQL: it cannot tell whether a statement is valid Postgres.
 */
export class FakePg implements PgQueryable, PgPool {
  readonly records = new Map<string, {value: Buffer; version: bigint}>();
  readonly history = new Map<string, Buffer>();
  /** Unix ms returned as `clock_timestamp()` */
  nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  /** `pg_is_in_recovery()` */
  inRecovery = false;
  /** Statements received, in order */
  readonly statements: {text: string; values: unknown[]}[] = [];
  /** When set, the next query rejects with this error, then clears */
  failNext: Error | null = null;

  standbyNames = "ANY 1 (standby_a, standby_b)";
  fsync = "on";
  fullPageWrites = "on";
  commitHook: ((session: EventEmitter) => Promise<void>) | null = null;
  readonly releases: (Error | undefined)[] = [];

  async connect(): Promise<PgSession> {
    const session = new EventEmitter();
    return Object.assign(session, {
      query: async (text: string, values?: unknown[]) => {
        const result = await this.query(text, values);
        if (text === "COMMIT") await this.commitHook?.(session);
        return result;
      },
      release: (error?: Error) => {
        this.releases.push(error);
      },
    });
  }

  async query(text: string, values: unknown[] = []): Promise<{rows: any[]}> {
    this.statements.push({text, values});
    if (this.failNext !== null) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    const sql = text.replace(/\s+/g, " ").trim();

    if (sql === "BEGIN ISOLATION LEVEL READ COMMITTED" || sql === "COMMIT") return {rows: []};
    if (sql.startsWith("SELECT set_config")) {
      return {
        rows: [
          {
            synchronous_commit: "on",
            standby_names: this.standbyNames,
            fsync: this.fsync,
            full_page_writes: this.fullPageWrites,
          },
        ],
      };
    }
    if (
      sql.startsWith("WITH r AS (UPDATE") ||
      sql.startsWith("SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now_ms")
    ) {
      const record = this.records.get(values[0] as string);
      return {
        rows: [
          {
            now_ms: this.nowMs,
            in_recovery: this.inRecovery,
            value: record === undefined ? null : Buffer.from(record.value),
            version: record === undefined ? null : record.version.toString(),
          },
        ],
      };
    }
    if (/^INSERT INTO \S+ \(key, value, version\) VALUES \(\$1, \$2, 1\) ON CONFLICT \(key\) DO NOTHING/.test(sql)) {
      const [key, value] = values as [string, Buffer];
      if (this.records.has(key)) return {rows: []};
      this.records.set(key, {value: Buffer.from(value), version: 1n});
      return {rows: [{version: "1"}]};
    }
    if (/^UPDATE \S+ SET value = \$2, version = version \+ 1 WHERE key = \$1 AND version = \$3::bigint/.test(sql)) {
      const [key, value, expected] = values as [string, Buffer, string];
      const record = this.records.get(key);
      if (record === undefined || record.version !== BigInt(expected)) return {rows: []};
      record.value = Buffer.from(value);
      record.version += 1n;
      return {rows: [{version: record.version.toString()}]};
    }
    if (
      /^SELECT name FROM \S+ WHERE name >= \$1 COLLATE "C" AND name < \$2 COLLATE "C" ORDER BY name COLLATE "C" DESC LIMIT 1$/.test(
        sql
      )
    ) {
      const [from, to] = values as [string, string];
      const names = this.sortedNames().filter((name) => bytesGte(name, from) && !bytesGte(name, to));
      const last = names.at(-1);
      return {rows: last === undefined ? [] : [{name: last}]};
    }
    if (
      /^INSERT INTO \S+ \(name, value\) VALUES \(\$1, \$2\) ON CONFLICT \(name\) DO NOTHING RETURNING name$/.test(sql)
    ) {
      const [name, value] = values as [string, Buffer];
      if (this.history.has(name)) return {rows: []};
      this.history.set(name, Buffer.from(value));
      return {rows: [{name}]};
    }
    const list =
      /^SELECT name FROM \S+ WHERE name > \$1 COLLATE "C" AND name >= \$2 COLLATE "C" AND name < \$3 COLLATE "C" ORDER BY name COLLATE "C" LIMIT (\d+)$/.exec(
        sql
      );
    if (list !== null) {
      const [after, from, to] = values as [string, string, string];
      const names = this.sortedNames().filter(
        (name) => bytesGte(name, from) && !bytesGte(name, to) && name !== after && bytesGte(name, after)
      );
      return {rows: names.slice(0, Number(list[1])).map((name) => ({name}))};
    }
    if (/^SELECT value FROM \S+ WHERE name = \$1$/.test(sql)) {
      const value = this.history.get(values[0] as string);
      return {rows: value === undefined ? [] : [{value: Buffer.from(value)}]};
    }
    if (/^DELETE FROM \S+ WHERE name = \$1$/.test(sql)) {
      this.history.delete(values[0] as string);
      return {rows: []};
    }
    throw new Error(`FakePg: unrecognised statement: ${sql}`);
  }

  private sortedNames(): string[] {
    return Array.from(this.history.keys()).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  }
}

function bytesGte(a: string, b: string): boolean {
  return Buffer.compare(Buffer.from(a), Buffer.from(b)) >= 0;
}
