// Shared by the `postgres` backends (03, 03c). Primary only.
// The application builds the connection (e.g. a `pg` `Pool`) and owns its lifetime; the backends do not
// import a driver. History uses autocommit; slashing operations own a checked-out transaction.

/** The part of a `pg` `Pool` / `Client` the stores use */
export interface PgQueryable {
  // biome-ignore lint/suspicious/noExplicitAny: rows are driver-typed
  query(text: string, values?: unknown[]): Promise<{rows: any[]}>;
}

export interface PgNotice {
  message?: string;
}

/** An exclusively checked-out pg PoolClient, including server warning delivery. */
export interface PgSession extends PgQueryable {
  on(event: "notice", listener: (notice: PgNotice) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  removeListener(event: "notice", listener: (notice: PgNotice) => void): void;
  removeListener(event: "error", listener: (error: Error) => void): void;
  /** Passing an error destroys the connection instead of returning it to the pool. */
  release(error?: Error): void;
}

export interface PgPool {
  connect(): Promise<PgSession>;
}

export interface PostgresSlashingStoreOptions {
  db: PgPool;
  /** Optionally schema-qualified. Defaults to slashing_records. */
  table?: string;
}

export interface PostgresStoreOptions {
  db: PgQueryable;
  /** Optionally schema-qualified. Defaults: `slashing_records`, `signing_history`. */
  table?: string;
}

const TABLE_REGEX = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

export function tableName(table: string | undefined, fallback: string): string {
  const name = table ?? fallback;
  // The name is interpolated into SQL text, so it must be a plain identifier
  if (!TABLE_REGEX.test(name)) throw new Error(`Invalid table name: ${JSON.stringify(name)}`);
  return name;
}
