// Shared by the `postgres` backends (03, 03c). Primary only.
// The application builds the connection (e.g. a `pg` `Pool`) and owns its lifetime; the backends do not
// import a driver. Every statement runs on its own in autocommit, under Read Committed.

/** The part of a `pg` `Pool` / `Client` the stores use */
export interface PgQueryable {
  // biome-ignore lint/suspicious/noExplicitAny: rows are driver-typed
  query(text: string, values?: unknown[]): Promise<{rows: any[]}>;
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
