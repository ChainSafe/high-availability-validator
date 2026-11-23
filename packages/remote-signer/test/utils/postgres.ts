import {randomBytes} from "node:crypto";
import net from "node:net";
import pg from "pg";
import {Logger, fromHex} from "@lodestar/utils";
import {PostgresStorePayload} from "../../src/bundle/types.js";
import {postgresInitSql, scramVerifier} from "../../src/node/postgres.js";
import {GVR_HEX, makeTlsFixture} from "./node.js";

// Helpers for the tests that need a real PostgreSQL server (test/e2e-mainnet/postgresStore.test.ts).

/**
 * Superuser connection URL of a disposable server, e.g. `postgres://postgres:pw@127.0.0.1:55432/postgres`.
 * Unset: the tests are skipped. The suite creates and drops its own databases and roles and, unless
 * `REMOTE_SIGNER_TEST_POSTGRES_CA` is set, turns TLS on with a certificate it generates.
 */
export const POSTGRES_URL = process.env.REMOTE_SIGNER_TEST_POSTGRES_URL;
/** PEM file of the CA of a server that already has TLS, valid for the URL's host */
export const POSTGRES_CA_FILE = process.env.REMOTE_SIGNER_TEST_POSTGRES_CA;

export interface TestDatabase {
  /** What a bundle would carry for the signer's role */
  store: PostgresStorePayload;
  role: string;
  /** Superuser connection to the test database */
  admin: pg.Client;
  /** A new `admin` connection, after the server went away */
  reconnect(): Promise<void>;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  /** Run the administrator's init SQL. Default true. */
  init?: boolean;
  /** Network the store is bound to. Default: the test network. */
  genesisValidatorsRoot?: string;
}

function adminClient(url: string, database?: string): pg.Client {
  const target = new URL(url);
  if (database !== undefined) target.pathname = `/${database}`;
  // The admin side is test plumbing: plain connection, whatever the server offers
  return new pg.Client({connectionString: target.toString(), ssl: false});
}

/**
 * A new database and a new login role, set up the way the deployment does it (11): the role is
 * created from a SCRAM verifier, never from the password, and the tables by the init SQL.
 */
export async function createTestDatabase(url: string, opts: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const id = randomBytes(6).toString("hex");
  const database = `rs_test_${id}`;
  const role = `rs_signer_${id}`;
  const password = randomBytes(24).toString("base64url");

  const maintenance = adminClient(url);
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${scramVerifier(password)}'`);
    await maintenance.query(`CREATE DATABASE "${database}"`);
    await maintenance.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    await maintenance.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
  } finally {
    await maintenance.end();
  }

  const connectAdmin = async (): Promise<pg.Client> => {
    const client = adminClient(url, database);
    await client.connect();
    // A test that takes the server away must not crash on this idle connection
    client.on("error", () => {});
    return client;
  };
  const admin = await connectAdmin();
  if (opts.init !== false) {
    await admin.query(
      await postgresInitSql({genesisValidatorsRoot: fromHex(opts.genesisValidatorsRoot ?? GVR_HEX), role})
    );
  }

  const target = new URL(url);
  const testDatabase: TestDatabase = {
    store: {
      type: "postgres",
      host: target.hostname,
      port: Number(target.port || 5432),
      database,
      user: role,
      password,
    },
    role,
    admin,
    reconnect: async () => {
      await testDatabase.admin.end().catch(() => {});
      testDatabase.admin = await connectAdmin();
    },
    drop: async () => {
      await testDatabase.admin.end().catch(() => {});
      const cleanup = adminClient(url);
      await cleanup.connect();
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        await cleanup.query(`DROP ROLE IF EXISTS "${role}"`);
      } finally {
        await cleanup.end();
      }
    },
  };
  return testDatabase;
}

/**
 * Crash the server: kill one backend with SIGKILL. The postmaster then discards shared memory,
 * terminates every other backend and recovers from the write-ahead log, which is what a power
 * loss leaves it with. Resolves when the server accepts connections again.
 */
export async function crashServer(url: string): Promise<void> {
  const victim = adminClient(url);
  await victim.connect();
  victim.on("error", () => {});
  // The shell that runs the program is a child of this connection's backend
  await victim.query("COPY (SELECT 1) TO PROGRAM 'kill -9 $PPID'").catch(() => {});
  await victim.end().catch(() => {});
  for (let attempt = 0; attempt < 100; attempt++) {
    const probe = adminClient(url);
    probe.on("error", () => {});
    try {
      await probe.connect();
      await probe.query("SELECT 1");
      await probe.end();
      return;
    } catch {
      await probe.end().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("The server did not come back after the crash");
}

/**
 * Turn TLS on in a disposable server, with a new self-signed certificate for 127.0.0.1 and
 * localhost. Writes the certificate and key into the server's data directory through large
 * objects (superuser only) and reloads the configuration. Returns the certificate: it is its own CA.
 */
export async function enableServerTls(url: string): Promise<string> {
  const fixture = makeTlsFixture();
  const admin = adminClient(url);
  await admin.connect();
  try {
    const dataDir = ((await admin.query("SHOW data_directory")).rows[0] as {data_directory: string}).data_directory;
    for (const [file, content] of [
      ["remote-signer-test.crt", fixture.cert],
      ["remote-signer-test.key", fixture.key],
    ]) {
      const path = `${dataDir}/${file}`;
      // `lo_export` refuses nothing and overwrites: the file is created by the server, mode 0600
      const {rows} = await admin.query("SELECT lo_from_bytea(0, $1) AS oid", [Buffer.from(content)]);
      const oid = (rows[0] as {oid: number}).oid;
      await admin.query("SELECT lo_export($1::oid, $2)", [oid, path]);
      await admin.query("SELECT lo_unlink($1::oid)", [oid]);
      // PostgreSQL refuses a private key that its group or others can read
      await admin.query(`COPY (SELECT 1) TO PROGRAM 'chmod 600 "${path}"'`);
    }
    await admin.query("ALTER SYSTEM SET ssl_cert_file = 'remote-signer-test.crt'");
    await admin.query("ALTER SYSTEM SET ssl_key_file = 'remote-signer-test.key'");
    await admin.query("ALTER SYSTEM SET ssl = on");
    await admin.query("SELECT pg_reload_conf()");
    for (let attempt = 0; attempt < 50; attempt++) {
      // `SHOW ssl` says "on" even when the certificate failed to load: ask the way a client does
      if (await serverOffersTls(url)) return fixture.cert;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The server did not turn TLS on: see its log");
  } finally {
    await admin.end();
  }
}

/** The server's answer to an `SSLRequest`: `S` */
export function serverOffersTls(url: string): Promise<boolean> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(target.port || 5432), target.hostname);
    socket.once("error", reject);
    socket.once("connect", () => socket.write(Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f])));
    socket.once("data", (answer) => {
      socket.destroy();
      resolve(answer.length === 1 && answer[0] === 0x53);
    });
  });
}

export interface TcpProxy {
  port: number;
  /** Drop every connection and refuse new ones: the server is gone */
  block(): void;
  unblock(): void;
  close(): Promise<void>;
}

/** A TCP relay in front of the server, so a test can take the server away and bring it back */
export async function tcpProxy(targetHost: string, targetPort: number): Promise<TcpProxy> {
  const sockets = new Set<net.Socket>();
  let blocked = false;
  const server = net.createServer((client) => {
    if (blocked) {
      client.destroy();
      return;
    }
    const upstream = net.connect(targetPort, targetHost);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    block: () => {
      blocked = true;
      for (const socket of sockets) socket.destroy();
    },
    unblock: () => {
      blocked = false;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export interface CapturedLog {
  logger: Logger;
  /** Every log call, with its context and error, as one string per call */
  lines: string[];
  text(): string;
}

/** A logger that keeps everything it is given, at every level */
export function captureLogger(): CapturedLog {
  const lines: string[] = [];
  const logger = new Proxy(
    {},
    {
      get:
        (_target, level: string) =>
        (message: string, context?: unknown, error?: Error): void => {
          const cause = error?.cause instanceof Error ? ` cause=${error.cause.stack}` : "";
          lines.push(`${level} ${message} ${JSON.stringify(context ?? {})} ${error?.stack ?? ""}${cause}`);
        },
    }
  ) as Logger;
  return {logger, lines, text: () => lines.join("\n")};
}
