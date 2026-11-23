import {createHash, createHmac, pbkdf2Sync, randomBytes} from "node:crypto";
import net from "node:net";
import {Duplex} from "node:stream";
import tls from "node:tls";
import pg from "pg";
import {META_KEY, MemorySlashingStore, initSlashingStore} from "@lodestar/signer";
import {PostgresHistoryStore, postgresHistorySchemaSql} from "@lodestar/signer/historyStore/stores/postgres";
import {PostgresSlashingStore, postgresSlashingSchemaSql} from "@lodestar/signer/slashingStore/stores/postgres";
import {Root} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {PostgresStorePayload} from "../bundle/types.js";
import type {Stores} from "./stores.js";

// The `postgres` store of 03 in the application: one `pg` pool whose sockets come from
// `platform.dial`, so inside a TEE every byte crosses the forwarder as untrusted transport.
// Behaviour of `pg` relied on here was read from pg 8.23.1 (`lib/connection.js`,
// `lib/client.js`, `lib/connection-parameters.js`, `lib/crypto/sasl.js`) and pg-pool 3.14.0.

export const DEFAULT_SLASHING_TABLE = "slashing_records";
export const DEFAULT_HISTORY_TABLE = "signing_history";

/** Dial through the platform, TLS handshake and SCRAM */
const CONNECT_TIMEOUT_MS = 10_000;
/** The server cancels a statement first; the client then gives up on the connection */
const STATEMENT_TIMEOUT_MS = 8_000;
const QUERY_TIMEOUT_MS = 10_000;
const POOL_SIZE = 10;
const POOL_END_TIMEOUT_MS = 10_000;
/** `SHOW synchronous_commit` values under which a reported commit is flushed, on the standbys too */
const DURABLE_COMMIT = ["on", "remote_apply"];

type Dial = (host: string, port: number) => Promise<Duplex>;

export interface PostgresStoresOptions {
  store: PostgresStorePayload;
  dial: Dial;
  logger: Logger;
}

/**
 * Boot step 3 (06) for `store.type = postgres`. Nothing connects until the first statement.
 * `init` refuses a database an administrator has not initialised: the signer never creates
 * tables or `meta` itself, so pointing it at an empty database cannot start a second signing
 * history for keys that have signed before.
 */
export function createPostgresStores(opts: PostgresStoresOptions): Stores {
  const {store, logger} = opts;
  const slashingTable = store.slashingTable ?? DEFAULT_SLASHING_TABLE;
  const historyTable = store.historyTable ?? DEFAULT_HISTORY_TABLE;
  const removed = scrubPgEnvironment();
  if (removed.length > 0) {
    logger.warn("Ignoring PostgreSQL environment variables: the store is configured by the bundle only", {
      names: removed.join(","),
    });
  }

  const pool = new pg.Pool({
    Client: ScramOnlyClient as unknown as new () => pg.ClientBase,
    host: store.host,
    port: store.port,
    database: store.database,
    user: store.user,
    password: store.password,
    // TLS is negotiated in `DialedSocket`, not by `pg`
    stream: () => new DialedSocket(opts.dial, store.tls === undefined ? null : tlsOptions(store)),
    ssl: false,
    // SCRAM-SHA-256-PLUS when the server offers it: binds the login to the TLS certificate.
    // `pg` takes the certificate from the stream's `getPeerCertificate`.
    enableChannelBinding: store.tls !== undefined,
    application_name: "remote-signer",
    max: POOL_SIZE,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    // Every new connection: a role or database default may differ from the server's
    verify: (client, done) => {
      // The pool listens for errors on idle clients only, and this client is not idle
      const onError = (): void => {};
      client.on("error", onError);
      verifyDurability(client)
        .finally(() => client.removeListener("error", onError))
        .then(() => done(), done);
    },
  });
  // An idle connection that dies emits here; without a listener that is an uncaught exception
  pool.on("error", (e) => logger.warn("PostgreSQL connection lost", {reason: redact(e.message, store)}));
  let warnedNoPassword = false;
  pool.on("connect", (client) => {
    const auth = (client as unknown as ScramOnlyClient).authMechanism ?? "none";
    logger.debug("PostgreSQL connection opened", {tls: store.tls !== undefined, auth});
    // `trust` in pg_hba.conf: the server let this role in without asking for the password
    if (auth === "none" && !warnedNoPassword) {
      warnedNoPassword = true;
      logger.warn("PostgreSQL server did not ask for a password: anyone who reaches it can log in as this role");
    }
  });

  const db = {
    query: async (text: string, values?: unknown[]): Promise<{rows: unknown[]}> => {
      try {
        return await pool.query(text, values);
      } catch (e) {
        throw describeError(e, store);
      }
    },
  };
  const slashing = new PostgresSlashingStore({db, table: slashingTable});
  const history = new PostgresHistoryStore({db, table: historyTable});

  let ended: Promise<void> | null = null;
  return {
    slashing,
    history,
    // 03: compare-and-swap is the guarantee across signers; a networked store has no owner
    acquire: async () => {},
    init: async (genesisValidatorsRoot) => {
      await assertInitialised({db, slashing, slashingTable, historyTable, genesisValidatorsRoot, logger});
    },
    release: () => {
      ended ??= endPool(pool, logger);
      return ended;
    },
  };
}

/**
 * `pg` fills settings the caller leaves out from libpq's environment variables (`PGOPTIONS`,
 * `PGSSLMODE`, `PGCLIENT_ENCODING`, ...). Some cannot be overridden with a neutral value, so
 * they are removed. Returns the names removed, never the values.
 */
export function scrubPgEnvironment(): string[] {
  const names = Object.keys(process.env).filter((name) => /^PG[A-Z_]+$/.test(name));
  for (const name of names) delete process.env[name];
  return names;
}

function tlsOptions(store: PostgresStorePayload): tls.ConnectionOptions {
  const serverName = store.tls?.serverName ?? store.host;
  return {
    // Replaces the default trust store: only the bundle's certificate authorities count
    ca: store.tls?.ca,
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    // SNI takes a DNS name only (RFC 6066 section 3)
    ...(net.isIP(serverName) === 0 ? {servername: serverName} : {}),
    // A DNS name or an IP address: Node matches an address against the certificate's IP names
    checkServerIdentity: (_host, cert) => tls.checkServerIdentity(serverName, cert),
  };
}

/**
 * A PostgreSQL server chooses the authentication method. SCRAM-SHA-256 proves knowledge of the
 * password in both directions without sending it; the cleartext and MD5 methods hand the
 * server the password or a replayable hash of it. The database host is outside the trust
 * boundary (11), so those two are refused before anything is sent.
 */
class ScramOnlyClient extends pg.Client {
  /** `SCRAM-SHA-256-PLUS` (bound to the TLS certificate), `SCRAM-SHA-256`, or null: no password was asked for */
  authMechanism: string | null = null;

  _handleAuthSASL(message: unknown): void {
    const base = pg.Client.prototype as unknown as Record<string, (this: pg.Client, message: unknown) => void>;
    base[SASL_HANDLER].call(this, message);
    // The session is dropped once the server's signature has been verified
    const session = (this as unknown as {saslSession?: {mechanism?: unknown} | null}).saslSession;
    if (typeof session?.mechanism === "string") this.authMechanism = session.mechanism;
  }

  _handleAuthCleartextPassword(): void {
    this.refuseAuthentication("cleartext");
  }

  _handleAuthMD5Password(): void {
    this.refuseAuthentication("MD5");
  }

  private refuseAuthentication(method: string): void {
    const connection = (this as unknown as {connection: {stream: Duplex; emit(event: string, e: Error): void}})
      .connection;
    const error = new Error(`The server asked for ${method} password authentication; only SCRAM-SHA-256 is accepted`);
    connection.emit("error", error);
    connection.stream.destroy();
  }
}

const SASL_HANDLER = "_handleAuthSASL";
/** The `pg.Client` handlers `ScramOnlyClient` overrides. A test checks `pg` still has them. */
export const PG_AUTH_HANDLERS = ["_handleAuthCleartextPassword", "_handleAuthMD5Password", SASL_HANDLER] as const;

/** `SSLRequest`: length 8, code 80877103 (PostgreSQL 17, 53.2.10 "SSL Session Encryption") */
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);

/**
 * The socket `pg` asks for. `pg` creates it synchronously, then calls `setNoDelay`,
 * `connect(port, host)` and waits for "connect" before it sends its startup message.
 * `connect` here dials through the platform and, with TLS, completes the handshake first:
 * `pg` is told `ssl: false` and only ever sees the encrypted stream.
 */
class DialedSocket extends Duplex {
  /** The stream from the platform, before any TLS */
  private raw: Duplex | null = null;
  /** What `pg` reads and writes: `raw`, or the TLS session on top of it */
  private inner: Duplex | null = null;
  private noDelay = false;
  private keepAlive: [boolean, number | undefined] | null = null;
  /** A write that arrived before the connection was ready */
  private pending: (() => void) | null = null;

  constructor(
    private readonly dial: Dial,
    private readonly tlsOptions: tls.ConnectionOptions | null
  ) {
    super();
  }

  connect(port: number, host: string): this {
    this.open(host, port).then(
      (inner) => {
        if (this.destroyed) {
          inner.destroy();
          return;
        }
        this.inner = inner;
        inner.on("data", (chunk: Buffer) => {
          if (!this.push(chunk)) inner.pause();
        });
        inner.on("end", () => this.push(null));
        inner.on("error", (e) => this.destroy(e));
        inner.on("close", () => this.destroy());
        this.emit("connect");
        const pending = this.pending;
        this.pending = null;
        pending?.();
      },
      (e: Error) => this.destroy(e)
    );
    return this;
  }

  private async open(host: string, port: number): Promise<Duplex> {
    const raw = await this.dial(host, port);
    this.raw = raw;
    if (this.destroyed) {
      raw.destroy();
      throw new Error("Connection closed while connecting");
    }
    const socket = raw as Partial<net.Socket>;
    if (this.noDelay) socket.setNoDelay?.(true);
    if (this.keepAlive !== null) socket.setKeepAlive?.(...this.keepAlive);
    return this.tlsOptions === null ? raw : startTls(raw, this.tlsOptions);
  }

  /** `pg` reads the certificate here for SCRAM channel binding (`tls-server-end-point`) */
  getPeerCertificate(detailed?: boolean): tls.PeerCertificate {
    if (!(this.inner instanceof tls.TLSSocket)) throw new Error("The connection has no TLS session");
    return this.inner.getPeerCertificate(detailed);
  }

  override _read(): void {
    this.inner?.resume();
  }

  override _write(chunk: Buffer, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    if (this.inner === null) {
      this.pending = () => this._write(chunk, encoding, callback);
      return;
    }
    this.inner.write(chunk, encoding, callback);
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (this.inner === null) callback();
    else this.inner.end(callback);
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.inner?.destroy();
    this.raw?.destroy();
    callback(error);
  }

  setNoDelay(noDelay = true): this {
    this.noDelay = noDelay;
    return this;
  }

  setKeepAlive(enable = false, initialDelay?: number): this {
    this.keepAlive = [enable, initialDelay];
    return this;
  }

  ref(): this {
    (this.raw as Partial<net.Socket> | null)?.ref?.();
    return this;
  }

  unref(): this {
    (this.raw as Partial<net.Socket> | null)?.unref?.();
    return this;
  }
}

/**
 * PostgreSQL's TLS start: the client sends `SSLRequest`, the server answers with the single
 * byte `S` or `N`, and on `S` the TLS handshake follows on the same connection. Nothing
 * received before the handshake completes is treated as protocol data: an attacker on the path
 * could have written it (PostgreSQL 17, 53.2.10).
 */
async function startTls(raw: Duplex, options: tls.ConnectionOptions): Promise<tls.TLSSocket> {
  raw.write(SSL_REQUEST);
  const answer = await readByte(raw);
  if (answer === 0x4e) throw new Error("The server does not offer TLS");
  if (answer !== 0x53) throw new Error("The server gave an invalid answer to the TLS request");
  if (raw.readableLength > 0) throw new Error("The server sent data before the TLS handshake");

  return new Promise((resolve, reject) => {
    const secure = tls.connect({...options, socket: raw});
    // A failed handshake emits "error", then "close"
    secure.once("error", reject);
    secure.once("close", () => reject(new Error("Connection closed during the TLS handshake")));
    secure.once("secureConnect", () => {
      secure.off("error", reject);
      resolve(secure);
    });
  });
}

/** One byte in paused mode, so that whatever follows stays in the stream for the TLS session */
function readByte(stream: Duplex): Promise<number> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, byte?: number): void => {
      stream.off("readable", onReadable);
      stream.off("end", onEnd);
      stream.off("close", onEnd);
      stream.off("error", onError);
      if (error !== null) reject(error);
      else resolve(byte as number);
    };
    const onReadable = (): void => {
      const chunk = stream.read(1) as Buffer | null;
      if (chunk !== null) done(null, chunk[0]);
    };
    const onEnd = (): void => done(new Error("Connection closed before the server answered the TLS request"));
    const onError = (e: Error): void => done(e);
    stream.on("readable", onReadable);
    stream.on("end", onEnd);
    stream.on("close", onEnd);
    stream.on("error", onError);
    onReadable();
  });
}

/**
 * A slashing record is a promise never to sign something else. It must survive a server
 * crash once `put` has returned: `synchronous_commit = off` reports commits that a crash can
 * still lose, and `fsync = off` voids crash recovery (PostgreSQL 17, 19.5 "Write Ahead Log").
 * This catches a misconfiguration. It is not a defence: the server reports its own settings.
 */
async function verifyDurability(client: pg.PoolClient): Promise<void> {
  const {rows} = await client.query(
    "SELECT current_setting('synchronous_commit') AS synchronous_commit, current_setting('fsync') AS fsync"
  );
  const row = rows[0] as {synchronous_commit: unknown; fsync: unknown} | undefined;
  if (row === undefined || typeof row.synchronous_commit !== "string" || typeof row.fsync !== "string") {
    throw new Error("PostgreSQL did not report its durability settings");
  }
  if (!DURABLE_COMMIT.includes(row.synchronous_commit)) {
    throw new Error(
      `PostgreSQL synchronous_commit is ${printable(row.synchronous_commit)}: the slashing store needs on or remote_apply`
    );
  }
  if (row.fsync !== "on") throw new Error("PostgreSQL fsync is off: the slashing store needs it on");
}

interface InitCheck {
  db: {query(text: string, values?: unknown[]): Promise<{rows: unknown[]}>};
  slashing: PostgresSlashingStore;
  slashingTable: string;
  historyTable: string;
  genesisValidatorsRoot: Root;
  logger: Logger;
}

/** Tables, privileges and `meta` are an administrator's to create: see `postgresInitSql` */
async function assertInitialised(check: InitCheck): Promise<void> {
  const {db, logger} = check;
  const {rows} = await db.query(
    [
      "SELECT pg_is_in_recovery() AS in_recovery, current_setting('is_superuser') AS is_superuser,",
      "  to_regclass($1::text) IS NOT NULL AS slashing_exists, to_regclass($2::text) IS NOT NULL AS history_exists",
    ].join("\n"),
    [check.slashingTable, check.historyTable]
  );
  const server = rows[0] as
    | {in_recovery: unknown; is_superuser: unknown; slashing_exists: unknown; history_exists: unknown}
    | undefined;
  if (server === undefined) throw new Error("PostgreSQL did not describe the store");
  if (server.in_recovery !== false) throw new Error("PostgreSQL server is a standby: the store needs the primary");
  const missing = [
    server.slashing_exists === true ? null : check.slashingTable,
    server.history_exists === true ? null : check.historyTable,
  ].filter((table) => table !== null);
  if (missing.length > 0) throw new Error(`PostgreSQL store has no table ${missing.join(", ")}. ${NOT_INITIALISED}`);

  const wanted: [table: string, privilege: string][] = [
    [check.slashingTable, "SELECT"],
    [check.slashingTable, "INSERT"],
    [check.slashingTable, "UPDATE"],
    [check.historyTable, "SELECT"],
    [check.historyTable, "INSERT"],
    [check.historyTable, "DELETE"],
  ];
  const privileges = await db.query(
    `SELECT ${wanted.map((_, i) => `has_table_privilege($${2 * i + 1}::text, $${2 * i + 2}::text) AS p${i}`).join(", ")}`,
    wanted.flat()
  );
  const granted = (privileges.rows[0] ?? {}) as Record<string, unknown>;
  const lacking = wanted.filter((_, i) => granted[`p${i}`] !== true).map(([table, p]) => `${p} on ${table}`);
  if (lacking.length > 0) throw new Error(`The database role lacks privileges on the store: ${lacking.join(", ")}`);
  if (server.is_superuser === "on") {
    logger.warn("The database role is a superuser: the signer needs table privileges only");
  }

  // The store wrapper is not in the way here: a failure is a boot error with its own message
  const meta = await check.slashing.get(META_KEY);
  if (meta.record === null) {
    throw new Error(`PostgreSQL store has no meta record for a network. ${NOT_INITIALISED}`);
  }
  // `Signer.init` checks that `meta` is for this network
}

const NOT_INITIALISED =
  "An administrator initialises a new store with the SQL of `remote-signer postgres init-sql`. " +
  "The signer does not: a store that is missing must not become a new signing history for keys that have signed before";

async function endPool(pool: pg.Pool, logger: Logger): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), POOL_END_TIMEOUT_MS);
  });
  // Waits for statements in flight; each is bounded by QUERY_TIMEOUT_MS
  const result = await Promise.race([pool.end().then(() => "ended" as const), timeout]);
  clearTimeout(timer);
  if (result === "timeout") logger.warn("PostgreSQL connections did not close in time");
}

/** One line, with what an operator needs and nothing secret */
function describeError(e: unknown, store: PostgresStorePayload): Error {
  const error = e as Error & {code?: string};
  const code = typeof error.code === "string" ? ` (${printable(error.code)})` : "";
  return new Error(
    `PostgreSQL store ${store.host}:${store.port}/${store.database}: ${redact(error.message ?? "", store)}${code}`,
    {cause: redactedCause(error, store)}
  );
}

/** The original stack, for debug logs, with the same redaction */
function redactedCause(error: Error, store: PostgresStorePayload): Error {
  const cause = new Error(redact(error.message ?? "", store));
  cause.stack = redact(error.stack ?? "", store);
  return cause;
}

/** Neither `pg` nor the server puts the password in a message; this does not rely on it */
function redact(text: string, store: PostgresStorePayload): string {
  return printable(text.split(store.password).join("[password]"));
}

function printable(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, " ").slice(0, 500);
}

export interface PostgresInitSqlOptions {
  genesisValidatorsRoot: Root;
  /** Database role the signer logs in as */
  role: string;
  slashingTable?: string;
  historyTable?: string;
}

const ROLE = /^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/;

/**
 * SQL an administrator runs once per store, as the database owner (06 "PostgreSQL store").
 * It creates the two tables, grants the signer's role exactly what the backends use, and binds
 * the store to one network. Running it again changes nothing: it never drops or overwrites.
 */
export async function postgresInitSql(opts: PostgresInitSqlOptions): Promise<string> {
  if (!ROLE.test(opts.role)) throw new Error("The role must be a PostgreSQL name of letters, digits, _ $ -");
  const slashingTable = opts.slashingTable ?? DEFAULT_SLASHING_TABLE;
  const historyTable = opts.historyTable ?? DEFAULT_HISTORY_TABLE;
  // The schema helpers validate the table names
  const slashingSchema = postgresSlashingSchemaSql(slashingTable);
  const historySchema = postgresHistorySchemaSql(historyTable);
  const role = `"${opts.role}"`;

  // The exact bytes `initSlashingStore` writes, taken from the signer package itself
  const memory = new MemorySlashingStore();
  await initSlashingStore(memory, opts.genesisValidatorsRoot);
  const meta = (await memory.get(META_KEY)).record;
  if (meta === null) throw new Error("No meta record was created");
  const metaHex = Buffer.from(meta.value).toString("hex");

  return [
    "BEGIN;",
    slashingSchema,
    historySchema,
    `REVOKE ALL ON ${slashingTable}, ${historyTable} FROM PUBLIC;`,
    `REVOKE ALL ON ${slashingTable}, ${historyTable} FROM ${role};`,
    "-- Slashing records are never deleted",
    `GRANT SELECT, INSERT, UPDATE ON ${slashingTable} TO ${role};`,
    `GRANT SELECT, INSERT, DELETE ON ${historyTable} TO ${role};`,
    "-- Binds the store to one network. An existing record is kept: the signer refuses a store of another network",
    `INSERT INTO ${slashingTable} (key, value, version) VALUES ('${META_KEY}', '\\x${metaHex}'::bytea, 1) ON CONFLICT (key) DO NOTHING;`,
    "COMMIT;",
    "",
  ].join("\n");
}

const SCRAM_SALT_BYTES = 16;
/** PostgreSQL's default `scram_iterations` */
export const SCRAM_DEFAULT_ITERATIONS = 4096;

/**
 * The SCRAM-SHA-256 verifier PostgreSQL stores for a password (RFC 5802 section 3, RFC 7677):
 * `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, the format of `pg_authid.rolpassword`.
 * `CREATE ROLE ... PASSWORD '<verifier>'` stores it as given, so whoever creates the signer's
 * role never holds the password (11). The verifier still lets its holder impersonate the server
 * to the signer and guess the password offline: handle it as a secret.
 */
export function scramVerifier(password: string, opts: {salt?: Uint8Array; iterations?: number} = {}): string {
  if (!/^[\x21-\x7e]{1,1024}$/.test(password)) {
    throw new Error("The password must be 1 to 1024 printable ASCII characters without spaces");
  }
  const iterations = opts.iterations ?? SCRAM_DEFAULT_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < 4096 || iterations > 9_999_999) {
    throw new Error("SCRAM iterations must be an integer from 4096 to 9999999");
  }
  const salt = Buffer.from(opts.salt ?? randomBytes(SCRAM_SALT_BYTES));
  if (salt.length < 8 || salt.length > 64) throw new Error("SCRAM salt must be 8 to 64 bytes");
  const saltedPassword = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", saltedPassword).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", saltedPassword).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}
