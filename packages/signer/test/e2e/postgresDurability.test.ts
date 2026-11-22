import {randomBytes} from "node:crypto";
import pg from "pg";
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {blockKey, encodeBlockRecord} from "../../src/slashingProtection/records.js";
import {SlashingProtection} from "../../src/slashingProtection/slashingProtection.js";
import {SlashingStore} from "../../src/slashingStore/slashingStore.js";
import {PostgresSlashingStore, postgresSlashingSchemaSql} from "../../src/slashingStore/stores/postgres.js";
import {SignerErrorCode} from "../../src/util/errors.js";
import {getMockLogger} from "../utils/logger.js";
import {PUBKEY_A, root, utf8} from "../utils/roots.js";

// Opt-in: a disposable PostgreSQL server configured as described in postgresDurability.md.
// The deliberately absent synchronous standby makes COMMIT wait until the test cancels it.
const url = process.env.SIGNER_POSTGRES_TEST_URL;

describe.skipIf(!url)("PostgreSQL synchronous commit cancellation", () => {
  const suffix = randomBytes(6).toString("hex");
  const table = `durability_${suffix}`;
  const applicationName = `signer_durability_${suffix}`;
  const admin = new pg.Client({connectionString: url, options: "-c synchronous_commit=local"});
  // The adapter must override this unsafe inherited setting for its own transactions.
  const pool = new pg.Pool({
    connectionString: url,
    application_name: applicationName,
    options: "-c synchronous_commit=off",
    max: 2,
  });
  const store = new PostgresSlashingStore({db: pool, table});

  beforeAll(async () => {
    await admin.connect();
    const {rows} = await admin.query("SHOW synchronous_standby_names");
    expect(rows[0].synchronous_standby_names).toBe("signer_test_unavailable");
    await admin.query(postgresSlashingSchemaSql(table));
  });

  beforeEach(async () => {
    await admin.query(`TRUNCATE ${table}`);
  });

  afterAll(async () => {
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1", [
      applicationName,
    ]);
    await pool.end();
    await admin.query(`DROP TABLE IF EXISTS ${table}`);
    await admin.end();
  });

  async function waitingBackend(): Promise<number> {
    let pid = 0;
    await vi.waitFor(
      async () => {
        const {rows} = await admin.query(
          "SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND wait_event = 'SyncRep'",
          [applicationName]
        );
        expect(rows).toHaveLength(1);
        pid = rows[0].pid;
      },
      {timeout: 5000, interval: 20}
    );
    return pid;
  }

  it("rejects a locally committed write when cancellation ends replication waiting with a warning", async () => {
    const outcome = store.put("meta", utf8("local-only"), null).catch((error: Error) => error);
    const pid = await waitingBackend();
    await admin.query("SELECT pg_cancel_backend($1)", [pid]);
    expect(await outcome).toMatchObject({message: expect.stringContaining("durability warning")});
    // PostgreSQL really committed it locally: this is the reservation a plain SELECT would expose.
    const {rows} = await admin.query(`SELECT value, version::text FROM ${table} WHERE key = 'meta'`);
    expect(rows).toEqual([{value: Buffer.from("local-only"), version: "1"}]);
  });

  it("an identical retry cannot use a visible local reservation without durable confirmation", async () => {
    const signingRoot = root(1);
    await admin.query(`INSERT INTO ${table} (key, value, version) VALUES ($1, $2, 1)`, [
      blockKey(PUBKEY_A),
      Buffer.from(encodeBlockRecord({lowerBound: null, entries: [{slot: 100, signingRoot}]})),
    ]);
    const logger = getMockLogger();
    const protection = new SlashingProtection({
      store: new SlashingStore(store, 10000, logger),
      logger,
      slotStartTimeMs: (slot) => slot * 1000,
      getTimeLowerBoundMs: () => 1000000,
    });
    let settled = false;
    const outcome = protection.checkAndSetBlock(PUBKEY_A, 100, signingRoot).then(
      (result) => {
        settled = true;
        return result;
      },
      (error: Error) => {
        settled = true;
        return error;
      }
    );
    const pid = await waitingBackend();
    expect(settled).toBe(false);
    await admin.query("SELECT pg_cancel_backend($1)", [pid]);
    expect(await outcome).toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    const {rows} = await admin.query(`SELECT version::text FROM ${table}`);
    expect(rows).toEqual([{version: "1"}]);
  });

  it("connection termination while waiting also refuses the write", async () => {
    const outcome = store.put("meta", utf8("local-only"), null).catch((error: Error) => error);
    await admin.query("SELECT pg_terminate_backend($1)", [await waitingBackend()]);
    expect(await outcome).toBeInstanceOf(Error);
  });
});
