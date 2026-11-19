import {Epoch} from "@lodestar/types";
import {HISTORY_PREFIX} from "../../constants.js";
import {PgQueryable, PostgresStoreOptions, tableName} from "../../util/postgres.js";
import {assertHistoryName, toBytes} from "../../util/storeKey.js";
import {IHistoryStore} from "../interface.js";
import {parseSegmentName, segmentName} from "../segment.js";

export type {PgQueryable, PostgresStoreOptions} from "../../util/postgres.js";

const DEFAULT_TABLE = "signing_history";
const LIST_PAGE_SIZE = 1000;

/** DDL for the history table. `COLLATE "C"`: names compare by byte value, as the other backends. */
export function postgresHistorySchemaSql(table?: string): string {
  return [
    `CREATE TABLE IF NOT EXISTS ${tableName(table, DEFAULT_TABLE)} (`,
    `  name text COLLATE "C" PRIMARY KEY,`,
    "  value bytea NOT NULL",
    ");",
  ].join("\n");
}

/** One row per segment, keyed by the segment name */
export class PostgresHistoryStore implements IHistoryStore {
  private readonly db: PgQueryable;
  private readonly sql: {latest: string; insert: string; list: string; read: string; remove: string};

  constructor(opts: PostgresStoreOptions) {
    this.db = opts.db;
    const table = tableName(opts.table, DEFAULT_TABLE);
    this.sql = {
      // Highest name under a prefix: range scan [$1, $2) on the primary key
      latest: `SELECT name FROM ${table} WHERE name >= $1 COLLATE "C" AND name < $2 COLLATE "C" ORDER BY name COLLATE "C" DESC LIMIT 1`,
      insert: `INSERT INTO ${table} (name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING RETURNING name`,
      list: `SELECT name FROM ${table} WHERE name > $1 COLLATE "C" AND name >= $2 COLLATE "C" AND name < $3 COLLATE "C" ORDER BY name COLLATE "C" LIMIT ${LIST_PAGE_SIZE}`,
      read: `SELECT value FROM ${table} WHERE name = $1`,
      remove: `DELETE FROM ${table} WHERE name = $1`,
    };
  }

  async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
    const first = segmentName(epoch, instanceId, 0);
    // `history/<epoch>/<instanceId>-`
    const segmentPrefix = first.slice(0, first.lastIndexOf("-") + 1);
    const latest = await this.db.query(this.sql.latest, [segmentPrefix, prefixEnd(segmentPrefix)]);
    const latestName = (latest.rows[0] as {name: string} | undefined)?.name;
    const parsed = latestName === undefined ? null : parseSegmentName(latestName);
    if (latestName !== undefined && parsed === null) {
      throw new Error(`Unexpected history item name: ${latestName}`);
    }
    const name = segmentName(epoch, instanceId, parsed === null ? 0 : parsed.seq + 1);

    const {rows} = await this.db.query(this.sql.insert, [name, Buffer.from(value)]);
    if (rows.length === 0) throw new Error(`History item already exists: ${name}`);
    return name;
  }

  async *list(): AsyncIterable<string> {
    let after = "";
    while (true) {
      const {rows} = await this.db.query(this.sql.list, [after, HISTORY_PREFIX, prefixEnd(HISTORY_PREFIX)]);
      for (const row of rows as {name: string}[]) yield row.name;
      if (rows.length < LIST_PAGE_SIZE) return;
      after = (rows.at(-1) as {name: string}).name;
    }
  }

  async read(name: string): Promise<Uint8Array> {
    assertHistoryName(name);
    const {rows} = await this.db.query(this.sql.read, [name]);
    if (rows.length === 0) throw new Error(`History item not found: ${name}`);
    return toBytes((rows[0] as {value: Uint8Array}).value);
  }

  async remove(name: string): Promise<void> {
    assertHistoryName(name);
    await this.db.query(this.sql.remove, [name]);
  }
}

/** Smallest string greater than every string that starts with `prefix` (ASCII prefixes, byte order) */
function prefixEnd(prefix: string): string {
  const last = prefix.charCodeAt(prefix.length - 1);
  if (prefix.length === 0 || last >= 0x7f) throw new Error("Prefix must be non-empty ASCII");
  return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}
