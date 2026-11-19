import {beforeEach, describe, expect, it} from "vitest";
import {PostgresHistoryStore, postgresHistorySchemaSql} from "../../../../src/historyStore/stores/postgres.js";
import {FakePg} from "../../../utils/fakes/postgres.js";
import {describeHistoryStore} from "../../../utils/storeSuites.js";

describe("historyStore / stores / PostgresHistoryStore", () => {
  let db: FakePg;

  beforeEach(() => {
    db = new FakePg();
  });

  // The list page size is 1000; use more segments than that
  describeHistoryStore("postgres", () => new PostgresHistoryStore({db}), {manySegments: 1001});

  it("rejects a table name that is not a plain identifier", () => {
    for (const table of ["history; DROP TABLE x", "a b", "", "1abc", "a.b.c", 'a"b']) {
      expect(() => new PostgresHistoryStore({db, table})).toThrow(/table name/);
    }
    expect(() => new PostgresHistoryStore({db, table: "signer.history"})).not.toThrow();
  });

  it("schema: history table with a byte-ordered text name", () => {
    const sql = postgresHistorySchemaSql();
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS signing_history");
    expect(sql).toContain('name text COLLATE "C" PRIMARY KEY');
    expect(() => postgresHistorySchemaSql("x; y")).toThrow(/table name/);
  });
});
