import {createHash, createHmac} from "node:crypto";
import net from "node:net";
import {Duplex} from "node:stream";
import tls from "node:tls";
import pg from "pg";
import {afterEach, beforeAll, describe, expect, it} from "vitest";
import {Logger, fromHex} from "@lodestar/utils";
import {PostgresStorePayload} from "../../../src/bundle/types.js";
import {
  PG_AUTH_HANDLERS,
  createPostgresStores,
  postgresInitSql,
  scramVerifier,
  scrubPgEnvironment,
} from "../../../src/node/postgres.js";
import {Stores, createStores, describeStore} from "../../../src/node/stores.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {makeTlsFixture} from "../../utils/node.js";

// No PostgreSQL here: a socket that speaks just enough of the protocol to misbehave.
// What a real server does is in test/e2e-mainnet/postgresStore.test.ts.

const PASSWORD = "unit-Test-Passw0rd";
const ROOT = fromHex(`0x${"42".repeat(32)}`);
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);

interface LogLine {
  level: string;
  message: string;
  context: unknown;
}

function captureLogger(): {logger: Logger; lines: LogLine[]} {
  const lines: LogLine[] = [];
  const logger = new Proxy(
    {},
    {
      get:
        (_target, level: string) =>
        (message: string, context?: unknown): void => {
          lines.push({level, message, context});
        },
    }
  ) as Logger;
  return {logger, lines};
}

/** `R` + length + code (+ salt): an authentication request */
function authRequest(code: number, extra: Buffer = Buffer.alloc(0)): Buffer {
  const message = Buffer.alloc(9 + extra.length);
  message.write("R", 0);
  message.writeUInt32BE(8 + extra.length, 1);
  message.writeUInt32BE(code, 5);
  extra.copy(message, 9);
  return message;
}

interface FakeServer {
  port: number;
  /** Everything clients sent, in the clear or inside TLS */
  received(): Buffer;
  close(): Promise<void>;
}

/** `onStartup` runs once per connection, with the first message the client sent */
async function fakeServer(
  onConnection: (socket: net.Socket, record: (chunk: Buffer) => void) => void
): Promise<FakeServer> {
  const chunks: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    onConnection(socket, (chunk) => chunks.push(chunk));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    received: () => Buffer.concat(chunks),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Hides everything of a socket but the stream: what a vsock connection looks like to `pg` */
function plainDuplex(socket: net.Socket): Duplex {
  const duplex = new Duplex({
    read: () => socket.resume(),
    write: (chunk, encoding, callback) => socket.write(chunk, encoding, callback),
    final: (callback) => socket.end(callback),
    destroy: (error, callback) => {
      socket.destroy();
      callback(error);
    },
  });
  socket.on("data", (chunk) => {
    if (!duplex.push(chunk)) socket.pause();
  });
  socket.on("end", () => duplex.push(null));
  socket.on("error", (e) => duplex.destroy(e));
  socket.on("close", () => duplex.destroy());
  return duplex;
}

describe("postgres store, against a misbehaving server", () => {
  let server: FakeServer | undefined;
  let stores: Stores | undefined;
  let fixture: ReturnType<typeof makeTlsFixture>;
  let otherCa: ReturnType<typeof makeTlsFixture>;

  beforeAll(() => {
    fixture = makeTlsFixture();
    otherCa = makeTlsFixture();
  });

  afterEach(async () => {
    await stores?.release();
    await server?.close();
    stores = undefined;
    server = undefined;
  });

  function open(
    port: number,
    overrides: Partial<PostgresStorePayload> = {},
    dial?: (host: string, port: number) => Promise<Duplex>
  ) {
    const {logger, lines} = captureLogger();
    const store: PostgresStorePayload = {
      type: "postgres",
      host: "127.0.0.1",
      port,
      database: "signer",
      user: "signer",
      password: PASSWORD,
      ...overrides,
    };
    const platform = new NonePlatform();
    stores = createPostgresStores({store, dial: dial ?? ((host, p) => platform.dial(host, p)), logger});
    return {stores, lines};
  }

  async function failure(run: Promise<unknown>): Promise<Error> {
    try {
      await run;
    } catch (e) {
      return e as Error;
    }
    throw new Error("Expected a rejection");
  }

  it.each([
    ["cleartext", authRequest(3)],
    ["MD5", authRequest(5, Buffer.from([1, 2, 3, 4]))],
  ])("refuses %s password authentication and sends nothing in reply", async (method, request) => {
    let startupBytes = 0;
    server = await fakeServer((socket, record) => {
      socket.once("data", (startup) => {
        record(startup);
        startupBytes = startup.length;
        socket.on("data", record);
        socket.write(request);
      });
    });
    const {stores: opened} = open(server.port);
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain(`The server asked for ${method} password authentication`);
    expect(error.message).toContain(`127.0.0.1:${server.port}/signer`);
    // Give a password message time to arrive, had one been sent
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.received().length).toBe(startupBytes);
    expect(server.received().toString("latin1")).not.toContain(PASSWORD);
  });

  it("with store.tls, sends nothing to a server that does not offer TLS", async () => {
    server = await fakeServer((socket, record) => {
      socket.on("data", (chunk) => {
        record(chunk);
        socket.write("N");
      });
    });
    const {stores: opened} = open(server.port, {tls: {ca: fixture.cert}});
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain("The server does not offer TLS");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.received().equals(SSL_REQUEST)).toBe(true);
  });

  it("refuses bytes sent along with the TLS answer", async () => {
    server = await fakeServer((socket, record) => {
      socket.on("data", (chunk) => {
        record(chunk);
        socket.write(Buffer.concat([Buffer.from("S"), authRequest(3)]));
      });
    });
    const {stores: opened} = open(server.port, {tls: {ca: fixture.cert}});
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain("The server sent data before the TLS handshake");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.received().equals(SSL_REQUEST)).toBe(true);
  });

  /** Answers `S`, then serves TLS with the fixture's certificate (valid for 127.0.0.1 and localhost) */
  function tlsServer(afterHandshake: (secure: tls.TLSSocket) => void): Promise<FakeServer> {
    return fakeServer((socket, record) => {
      socket.once("data", () => {
        socket.write("S");
        const secure = new tls.TLSSocket(socket, {
          isServer: true,
          secureContext: tls.createSecureContext({cert: fixture.cert, key: fixture.key}),
        });
        secure.on("error", () => {});
        secure.on("data", record);
        secure.once("secure", () => afterHandshake(secure));
      });
    });
  }

  it("refuses an answer to the TLS request that is neither S nor N, without showing it", async () => {
    server = await fakeServer((socket, record) => {
      socket.on("data", (chunk) => {
        record(chunk);
        socket.write("Eplease connect without TLS");
      });
    });
    const {stores: opened} = open(server.port, {tls: {ca: fixture.cert}});
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain("The server gave an invalid answer to the TLS request");
    expect(error.message).not.toContain("please connect");
    expect(server.received().equals(SSL_REQUEST)).toBe(true);
  });

  const viaSocket = (): undefined => undefined;
  const viaPlainStream = () => {
    const platform = new NonePlatform();
    return async (host: string, port: number) => plainDuplex((await platform.dial(host, port)) as net.Socket);
  };

  it.each([
    ["a socket", viaSocket],
    ["a stream that is not a socket", viaPlainStream],
  ])("refuses a server certificate that the bundle's CA did not sign, over %s", async (_name, dial) => {
    server = await tlsServer(() => {});
    const {stores: opened} = open(server.port, {tls: {ca: otherCa.cert}}, dial());
    const error = await failure(opened.init(ROOT));
    expect(error.message).toMatch(/self-signed certificate|unable to verify/);
    expect(server.received().length).toBe(0);
  });

  it("refuses a server certificate for another name", async () => {
    server = await tlsServer(() => {});
    const {stores: opened} = open(server.port, {tls: {ca: fixture.cert, serverName: "db.example.org"}});
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain("does not match certificate's altnames");
    expect(server.received().length).toBe(0);
  });

  it("verifies the certificate against store.tls.serverName, over a stream that is not a socket", async () => {
    // The fixture's certificate names `localhost`; the connection goes to the IP address
    server = await tlsServer((secure) => secure.once("data", () => secure.write(authRequest(3))));
    const {stores: opened} = open(server.port, {tls: {ca: fixture.cert, serverName: "localhost"}}, viaPlainStream());
    const error = await failure(opened.init(ROOT));
    // The handshake passed: the startup message arrived inside TLS, and the refusal is the next step
    expect(error.message).toContain("only SCRAM-SHA-256 is accepted");
    expect(server.received().readUInt32BE(4)).toBe(196608);
    expect(server.received().toString("latin1")).not.toContain(PASSWORD);
  });

  it("reports a refused connection without the password", async () => {
    server = await fakeServer(() => {});
    const {port} = server;
    await server.close();
    server = undefined;
    const {stores: opened} = open(port);
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain(`PostgreSQL store 127.0.0.1:${port}/signer`);
    expect(error.message).toContain("ECONNREFUSED");
    expect(`${error.message}${error.stack}${String(error.cause)}`).not.toContain(PASSWORD);
  });

  it("removes a password that a server puts in its error message", async () => {
    server = await fakeServer((socket) => {
      socket.once("data", () => {
        const text = Buffer.from(`SFATAL\0C28000\0Mrejected ${PASSWORD}\0\0`, "latin1");
        const header = Buffer.alloc(5);
        header.write("E", 0);
        header.writeUInt32BE(4 + text.length, 1);
        socket.write(Buffer.concat([header, text]));
      });
    });
    const {stores: opened} = open(server.port);
    const error = await failure(opened.init(ROOT));
    expect(error.message).toContain("rejected [password]");
    expect(`${error.message}${error.stack}${(error.cause as Error).stack}`).not.toContain(PASSWORD);
  });
});

describe("postgres store, configuration", () => {
  const store: PostgresStorePayload = {
    type: "postgres",
    host: "10.0.0.5",
    port: 5432,
    database: "signer",
    user: "signer",
    password: PASSWORD,
  };
  const options = (tee: string, dangerouslyInsecure = false) => ({
    tee,
    platform: new NonePlatform(),
    dangerouslyInsecure,
    logger: captureLogger().logger,
  });

  it("still overrides the pg handlers it depends on", () => {
    for (const handler of PG_AUTH_HANDLERS) {
      expect(typeof (pg.Client.prototype as unknown as Record<string, unknown>)[handler], handler).toBe("function");
    }
  });

  it("requires TLS inside a TEE", async () => {
    await expect(createStores(store, options("nitro"))).rejects.toThrow("needs store.tls with --tee nitro");
    await expect(createStores({...store, host: "127.0.0.1"}, options("nitro"))).rejects.toThrow("needs store.tls");
  });

  it("on a trusted host allows no TLS on loopback only, unless --dangerously-insecure", async () => {
    await expect(createStores(store, options("none"))).rejects.toThrow("The postgres store has no TLS");
    for (const stores of [
      await createStores({...store, host: "127.0.0.1"}, options("none")),
      await createStores({...store, host: "localhost"}, options("mock")),
      await createStores(store, options("none", true)),
    ]) {
      await stores.release();
    }
  });

  it("describes the store for logs without credentials", () => {
    const described = describeStore({...store, tls: {ca: "-----BEGIN CERTIFICATE-----"}});
    expect(described).toEqual({store: "postgres", storeEndpoint: "10.0.0.5:5432/signer", storeTls: true});
    expect(JSON.stringify(described)).not.toContain(PASSWORD);
  });

  it("ignores libpq environment variables and names them without their values", () => {
    process.env.PGOPTIONS = "-c synchronous_commit=off";
    process.env.PGPASSWORD = "from-the-environment";
    const removed = scrubPgEnvironment();
    expect(removed).toEqual(expect.arrayContaining(["PGOPTIONS", "PGPASSWORD"]));
    expect(process.env.PGOPTIONS).toBeUndefined();
    expect(process.env.PGPASSWORD).toBeUndefined();
  });
});

describe("postgresInitSql", () => {
  it("creates both tables, grants the least the signer needs and binds the network", async () => {
    const sql = await postgresInitSql({genesisValidatorsRoot: ROOT, role: "signer"});
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS slashing_records (");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS signing_history (");
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE ON slashing_records TO "signer";');
    expect(sql).toContain('GRANT SELECT, INSERT, DELETE ON signing_history TO "signer";');
    expect(sql).toContain("REVOKE ALL ON slashing_records, signing_history FROM PUBLIC;");
    expect(sql).not.toMatch(/DROP|TRUNCATE|DELETE ON slashing_records/);

    const meta = /VALUES \('meta', '\\x([0-9a-f]+)'::bytea, 1\) ON CONFLICT \(key\) DO NOTHING;/.exec(sql);
    expect(meta).not.toBeNull();
    expect(JSON.parse(Buffer.from((meta as RegExpExecArray)[1], "hex").toString("utf8"))).toEqual({
      version: 1,
      genesisValidatorsRoot: `0x${"42".repeat(32)}`,
    });
  });

  it("uses the given table names", async () => {
    const sql = await postgresInitSql({
      genesisValidatorsRoot: ROOT,
      role: "app_signer",
      slashingTable: "signer.records",
      historyTable: "signer.history",
    });
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE ON signer.records TO "app_signer";');
    expect(sql).toContain("INSERT INTO signer.records (key, value, version)");
  });

  it("refuses names that are not plain identifiers", async () => {
    await expect(postgresInitSql({genesisValidatorsRoot: ROOT, role: 'x"; DROP ROLE y; --'})).rejects.toThrow("role");
    await expect(
      postgresInitSql({genesisValidatorsRoot: ROOT, role: "signer", slashingTable: "a; DROP TABLE b"})
    ).rejects.toThrow("Invalid table name");
  });
});

describe("scramVerifier", () => {
  // RFC 7677 section 3: user "user", password "pencil"
  const salt = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
  const authMessage =
    "n=user,r=rOprNGfwEbeRWgbNEkqO," +
    "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096," +
    "c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
  const clientProof = Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64");
  const serverSignature = "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=";

  it("gives the keys of the RFC 7677 example exchange", () => {
    const verifier = scramVerifier("pencil", {salt, iterations: 4096});
    const match = /^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$([A-Za-z0-9+/]{43}=):([A-Za-z0-9+/]{43}=)$/.exec(
      verifier
    );
    expect(match).not.toBeNull();
    const [, storedKeyB64, serverKeyB64] = match as RegExpExecArray;
    const storedKey = Buffer.from(storedKeyB64, "base64");
    const serverKey = Buffer.from(serverKeyB64, "base64");

    // ServerSignature := HMAC(ServerKey, AuthMessage)
    expect(createHmac("sha256", serverKey).update(authMessage).digest("base64")).toBe(serverSignature);
    // ClientKey := ClientProof XOR HMAC(StoredKey, AuthMessage), and StoredKey := H(ClientKey)
    const clientSignature = createHmac("sha256", storedKey).update(authMessage).digest();
    const clientKey = Buffer.from(clientProof.map((byte, i) => byte ^ clientSignature[i]));
    expect(createHash("sha256").update(clientKey).digest().equals(storedKey)).toBe(true);
  });

  it("uses a new salt each time and never contains the password", () => {
    const a = scramVerifier(PASSWORD);
    const b = scramVerifier(PASSWORD);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PASSWORD);
    expect(a).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/);
  });

  it("refuses passwords SCRAM would normalise, and weak parameters", () => {
    expect(() => scramVerifier("pass word")).toThrow("printable ASCII");
    expect(() => scramVerifier("pässword")).toThrow("printable ASCII");
    expect(() => scramVerifier(PASSWORD, {iterations: 1000})).toThrow("iterations");
    expect(() => scramVerifier(PASSWORD, {salt: new Uint8Array(4)})).toThrow("salt");
  });
});
