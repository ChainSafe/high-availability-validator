import pg from "pg";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {
  PgPool,
  PostgresSlashingStore,
  postgresSlashingSchemaSql,
} from "../../../../src/slashingStore/stores/postgres.js";
import {FakePg} from "../../../utils/fakes/postgres.js";
import {utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

describe("slashingStore / stores / PostgresSlashingStore", () => {
  let db: FakePg;

  beforeEach(() => {
    db = new FakePg();
  });

  describeSlashingStore("postgres", () => new PostgresSlashingStore({db}));

  it("a pg Pool satisfies the connection interface", () => {
    const pool: PgPool = new pg.Pool({max: 0});
    expect(typeof pool.connect).toBe("function");
  });

  it("serverTimeMs is the server's clock_timestamp(), for a hit and for a miss", async () => {
    const store = new PostgresSlashingStore({db});
    db.nowMs = 1_700_000_000_123.456;
    expect((await store.get("meta")).serverTimeMs).toBe(db.nowMs);
    await store.put("meta", utf8("one"), null);
    expect((await store.get("meta")).serverTimeMs).toBe(db.nowMs);
    expect(db.statements.find(({text}) => text.startsWith("WITH r AS"))?.text).toContain("clock_timestamp()");
    expect(db.statements.find(({text}) => text.startsWith("WITH r AS"))?.text).not.toContain("now()");
  });

  it("refuses a standby server", async () => {
    const store = new PostgresSlashingStore({db});
    db.inRecovery = true;
    await expect(store.get("meta")).rejects.toThrow(/standby/);
  });

  it("does not release a matching record before its durability commit completes", async () => {
    const store = new PostgresSlashingStore({db});
    await store.put("meta", utf8("one"), null);
    let finish!: () => void;
    db.commitHook = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    let settled = false;
    const read = store.get("meta").then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(settled).toBe(false);
    finish();
    expect((await read).record?.version).toBe("1");
  });

  it.each(["get", "put"] as const)(
    "refuses %s when COMMIT succeeds with a replication cancellation warning",
    async (operation) => {
      const store = new PostgresSlashingStore({db});
      await store.put("meta", utf8("one"), null);
      db.commitHook = async (session) => {
        session.emit("notice", {message: "replication wait cancelled"});
      };
      const result = operation === "get" ? store.get("meta") : store.put("meta", utf8("two"), "1");
      await expect(result).rejects.toThrow(/durability warning/);
      expect(db.releases.at(-1)).toBeInstanceOf(Error);
    }
  );

  it.each(["standbyNames", "fsync", "fullPageWrites"] as const)("refuses unsafe %s configuration", async (setting) => {
    const store = new PostgresSlashingStore({db});
    db[setting] = setting === "standbyNames" ? "" : "off";
    await expect(store.get("meta")).rejects.toThrow(/durable synchronous replication/);
    expect(db.records.size).toBe(0);
    expect(db.releases.at(-1)).toBeInstanceOf(Error);
  });

  it("versions count up from 1", async () => {
    const store = new PostgresSlashingStore({db});
    const v1 = await store.put("meta", utf8("one"), null);
    const v2 = await store.put("meta", utf8("two"), v1);
    expect([v1, v2]).toEqual(["1", "2"]);
  });

  it("a version token that is not a positive integer is rejected before any statement", async () => {
    const store = new PostgresSlashingStore({db});
    for (const token of ["", "0", "-1", "1.5", "abc", "1; DROP TABLE x"]) {
      await expect(store.put("meta", utf8("x"), token)).rejects.toThrow(/version/);
    }
    expect(db.statements).toHaveLength(0);
  });

  it("keys and values are bound parameters, never part of the statement text", async () => {
    const store = new PostgresSlashingStore({db});
    await store.put("block/0xaa", utf8("payload"), null);
    await store.get("block/0xaa");
    for (const {text} of db.statements) {
      expect(text).not.toContain("0xaa");
      expect(text).not.toContain("payload");
    }
  });

  it("a query error rejects", async () => {
    const store = new PostgresSlashingStore({db});
    db.failNext = new Error("connection reset");
    await expect(store.get("meta")).rejects.toThrow("connection reset");
    db.failNext = new Error("connection reset");
    await expect(store.put("meta", utf8("x"), null)).rejects.toThrow("connection reset");
  });

  it("rejects a table name that is not a plain identifier", () => {
    for (const table of ["records; DROP TABLE x", "a b", "", "1abc", "a.b.c", 'a"b']) {
      expect(() => new PostgresSlashingStore({db, table})).toThrow(/table name/);
    }
    expect(() => new PostgresSlashingStore({db, table: "signer.records"})).not.toThrow();
  });

  it("schema: records table with a byte-ordered text key", () => {
    const sql = postgresSlashingSchemaSql();
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS slashing_records");
    expect(sql).toContain('key text COLLATE "C" PRIMARY KEY');
    expect(postgresSlashingSchemaSql("signer.records")).toContain("signer.records");
    expect(() => postgresSlashingSchemaSql("x; y")).toThrow(/table name/);
  });
});
