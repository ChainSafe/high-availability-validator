import fs from "node:fs";
import path from "node:path";
import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {SecretKey} from "@chainsafe/blst";
import {toHex, toPubkeyHex} from "@lodestar/utils";
import {PostgresStorePayload, SignerConfig} from "../../src/bundle/types.js";
import {SignerNode} from "../../src/node/signerNode.js";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  TestMessage,
  TestResponse,
  attestationMessage,
  blockMessage,
  makeTlsFixture,
  pubkeys,
  request,
  secretKeys,
  testLaunchConfig,
  testSignerConfig,
  verifySignature,
} from "../utils/node.js";
import {
  CapturedLog,
  POSTGRES_CA_FILE,
  POSTGRES_URL,
  TcpProxy,
  TestDatabase,
  captureLogger,
  crashServer,
  createTestDatabase,
  enableServerTls,
  serverOffersTls,
  tcpProxy,
} from "../utils/postgres.js";
import {
  FORWARDER_READY,
  Fixture,
  SignerProcess,
  assertBuildIsFresh,
  createFixture,
  runCli,
  startSigner,
} from "../utils/process.js";

// The `postgres` store against a real PostgreSQL server. Skipped unless
// REMOTE_SIGNER_TEST_POSTGRES_URL names a disposable server (test/utils/postgres.ts):
//
//   docker run -d --name remote-signer-pg-test -p 127.0.0.1:55432:5432 \
//     -e POSTGRES_PASSWORD=test-admin-password postgres:17-alpine
//   REMOTE_SIGNER_TEST_POSTGRES_URL=postgres://postgres:test-admin-password@127.0.0.1:55432/postgres \
//     pnpm vitest run --project e2e-mainnet packages/remote-signer/test/e2e-mainnet/postgresStore.test.ts
//
// The executable tests at the end also need `pnpm build`.

const SERVER_URL = POSTGRES_URL as string;

describe.skipIf(POSTGRES_URL === undefined)("postgres store, real PostgreSQL", () => {
  let db: TestDatabase | undefined;
  let log: CapturedLog;
  const nodes: SignerNode[] = [];
  const proxies: TcpProxy[] = [];

  afterEach(async () => {
    await Promise.all(nodes.splice(0).map((node) => node.close()));
    await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
    await db?.drop();
    db = undefined;
  });

  async function startNode(store: PostgresStorePayload, config: Partial<SignerConfig> = {}): Promise<SignerNode> {
    log ??= captureLogger();
    const node = await SignerNode.init({
      launch: testLaunchConfig(),
      config: testSignerConfig({store, ...config}),
      logger: log.logger,
    });
    nodes.push(node);
    return node;
  }

  async function stop(node: SignerNode): Promise<void> {
    nodes.splice(nodes.indexOf(node), 1);
    await node.close();
  }

  function sign(node: SignerNode, pubkey: string, message: TestMessage): Promise<TestResponse> {
    return request(`http://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkey}`, {body: message.body});
  }

  async function record(database: TestDatabase, key: string): Promise<{version: string; value: any} | null> {
    const {rows} = await database.admin.query(
      "SELECT version::text AS version, convert_from(value, 'UTF8') AS value FROM slashing_records WHERE key = $1",
      [key]
    );
    return rows.length === 0 ? null : {version: rows[0].version, value: JSON.parse(rows[0].value)};
  }

  async function bootFailure(store: PostgresStorePayload, config: Partial<SignerConfig> = {}): Promise<Error> {
    try {
      await startNode(store, config);
    } catch (e) {
      return e as Error;
    }
    throw new Error("Expected the signer to refuse to start");
  }

  beforeAll(() => {
    log = captureLogger();
  });

  describe("signing", () => {
    it("starts on a store an administrator initialised, signs, and writes the record and the history", async () => {
      db = await createTestDatabase(SERVER_URL);
      const node = await startNode(db.store);
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const block = blockMessage(CURRENT_SLOT);
      for (const message of [attestation, block]) {
        const res = await sign(node, pubkeys[0], message);
        expect(res.status, res.text).toBe(200);
        expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      }

      const attested = await record(db, `attestation/${pubkeys[0]}`);
      expect(attested?.version).toBe("1");
      expect(attested?.value.entries).toEqual([
        {
          sourceEpoch: String(CURRENT_EPOCH - 1),
          targetEpoch: String(CURRENT_EPOCH),
          signingRoot: toHex(attestation.signingRoot),
        },
      ]);
      expect((await record(db, `block/${pubkeys[0]}`))?.value.entries).toEqual([
        {slot: String(CURRENT_SLOT), signingRoot: toHex(block.signingRoot)},
      ]);

      // History is flushed at shutdown
      await stop(node);
      const {rows} = await db.admin.query("SELECT name FROM signing_history");
      expect(rows.length).toBeGreaterThan(0);
    });

    it("after a restart refuses what conflicts and signs the identical message again without a write", async () => {
      db = await createTestDatabase(SERVER_URL);
      const attestation = attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2);
      const block = blockMessage(CURRENT_SLOT);

      const first = await startNode(db.store);
      const signedAttestation = await sign(first, pubkeys[0], attestation);
      const signedBlock = await sign(first, pubkeys[0], block);
      expect(signedAttestation.status, signedAttestation.text).toBe(200);
      expect(signedBlock.status, signedBlock.text).toBe(200);
      await stop(first);

      // A new process: nothing is remembered but what the database holds
      const second = await startNode(db.store);
      for (const [name, conflicting] of [
        ["double vote", attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2, 0xcc)],
        ["surrounding vote", attestationMessage(CURRENT_EPOCH - 4, CURRENT_EPOCH - 1)],
        ["double proposal", blockMessage(CURRENT_SLOT, 0xcc)],
      ] as const) {
        const res = await sign(second, pubkeys[0], conflicting);
        expect(res.status, `${name}: ${res.text}`).toBe(412);
      }

      // 03 rule 1: an identical message is allowed and writes nothing
      const again = await sign(second, pubkeys[0], attestation);
      expect(again.status, again.text).toBe(200);
      expect(again.json.signature).toBe(signedAttestation.json.signature);
      const blockAgain = await sign(second, pubkeys[0], block);
      expect(blockAgain.json.signature).toBe(signedBlock.json.signature);
      expect((await record(db, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      expect((await record(db, `block/${pubkeys[0]}`))?.version).toBe("1");
    });

    it("a signer started with more keys leaves the existing records as they are", async () => {
      db = await createTestDatabase(SERVER_URL);
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const first = await startNode(db.store);
      expect((await sign(first, pubkeys[0], attestation)).status).toBe(200);
      await stop(first);
      const before = await record(db, `attestation/${pubkeys[0]}`);

      const extra = SecretKey.fromKeygen(new Uint8Array(32).fill(3));
      const extraPubkey = toPubkeyHex(extra.toPublicKey().toBytes());
      const second = await startNode(db.store, {
        keys: [...secretKeys, extra].map((sk) => ({scheme: "bls12381", secretKey: toHex(sk.toBytes())})),
      });
      expect((await sign(second, extraPubkey, attestation)).status).toBe(200);
      expect(await record(db, `attestation/${pubkeys[0]}`)).toEqual(before);
      const conflicting = await sign(second, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc));
      expect(conflicting.status, conflicting.text).toBe(412);
    });

    it("two signers on one store sign at most one of many conflicting attestations", async () => {
      db = await createTestDatabase(SERVER_URL);
      const signers = [await startNode(db.store), await startNode(db.store)];
      const messages = Array.from({length: 20}, (_, i) =>
        attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0x10 + i)
      );
      const responses = await Promise.all(messages.map((message, i) => sign(signers[i % 2], pubkeys[1], message)));

      const signed = responses.filter((res) => res.status === 200);
      expect(signed.length).toBe(1);
      // A signer that keeps losing the compare-and-swap gives up with 500: it never signs
      expect(responses.filter((res) => res.status !== 200).every((res) => [412, 500].includes(res.status))).toBe(true);
      const stored = await record(db, `attestation/${pubkeys[1]}`);
      expect(stored?.value.entries.length).toBe(1);
      const winner = messages[responses.findIndex((res) => res.status === 200)];
      expect(stored?.value.entries[0].signingRoot).toBe(toHex(winner.signingRoot));
    });

    it("two signers on one store both sign the identical attestation, from one record", async () => {
      db = await createTestDatabase(SERVER_URL);
      const signers = [await startNode(db.store), await startNode(db.store)];
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const responses = await Promise.all(
        Array.from({length: 10}, (_, i) => sign(signers[i % 2], pubkeys[0], message))
      );
      expect(responses.map((res) => res.status)).toEqual(new Array(10).fill(200));
      expect(new Set(responses.map((res) => res.json.signature)).size).toBe(1);
      expect((await record(db, `attestation/${pubkeys[0]}`))?.version).toBe("1");
    });
  });

  describe("refusing to start", () => {
    it("on a database that was not initialised, and creates nothing in it", async () => {
      db = await createTestDatabase(SERVER_URL, {init: false});
      const error = await bootFailure(db.store);
      expect(error.message).toContain("PostgreSQL store has no table slashing_records, signing_history");
      expect(error.message).toContain("remote-signer postgres init-sql");
      const {rows} = await db.admin.query(
        "SELECT to_regclass('slashing_records') AS slashing, to_regclass('signing_history') AS history"
      );
      expect(rows[0]).toEqual({slashing: null, history: null});
    });

    it("on tables without a network binding, and does not create one", async () => {
      db = await createTestDatabase(SERVER_URL);
      await db.admin.query("DELETE FROM slashing_records WHERE key = 'meta'");
      const error = await bootFailure(db.store);
      expect(error.message).toContain("PostgreSQL store has no meta record");
      expect((await db.admin.query("SELECT count(*)::int AS n FROM slashing_records")).rows[0].n).toBe(0);
    });

    it("on a store of another network", async () => {
      db = await createTestDatabase(SERVER_URL, {genesisValidatorsRoot: `0x${"99".repeat(32)}`});
      const error = await bootFailure(db.store);
      expect(error.message).toContain("different genesisValidatorsRoot");
    });

    it("when the role lacks a privilege, and names it", async () => {
      db = await createTestDatabase(SERVER_URL);
      await db.admin.query(`REVOKE UPDATE ON slashing_records FROM "${db.role}"`);
      const error = await bootFailure(db.store);
      expect(error.message).toContain("The database role lacks privileges on the store: UPDATE on slashing_records");
    });

    it("with a wrong password, without printing either password", async () => {
      db = await createTestDatabase(SERVER_URL);
      const wrong = "not-the-Passw0rd";
      const error = await bootFailure({...db.store, password: wrong});
      expect(error.message).toContain("password authentication failed");
      expect(error.message).toContain("(28P01)");
      for (const text of [error.message, error.stack ?? "", log.text()]) {
        expect(text).not.toContain(wrong);
        expect(text).not.toContain(db.store.password);
      }
    });

    it("when commits are reported before they are durable", async () => {
      db = await createTestDatabase(SERVER_URL);
      await db.admin.query(`ALTER ROLE "${db.role}" SET synchronous_commit = off`);
      const error = await bootFailure(db.store);
      expect(error.message).toContain("synchronous_commit is off");
    });
  });

  describe("database role", () => {
    it("starts as a superuser, with a warning", async () => {
      db = await createTestDatabase(SERVER_URL);
      const admin = new URL(SERVER_URL);
      const before = log.lines.length;
      await startNode({
        ...db.store,
        user: decodeURIComponent(admin.username),
        password: decodeURIComponent(admin.password),
      });
      expect(log.lines.slice(before).join("\n")).toContain("The database role is a superuser");
    });

    it("starts without a warning when the role can do no more than it needs", async () => {
      db = await createTestDatabase(SERVER_URL);
      const before = log.lines.length;
      await startNode(db.store);
      expect(log.lines.slice(before).join("\n")).not.toContain("superuser");
      // Least privilege, as granted by the init SQL: the signer cannot delete a slashing record
      const {rows} = await db.admin.query(
        `SELECT has_table_privilege('${db.role}', 'slashing_records', 'DELETE') AS delete,
                has_table_privilege('${db.role}', 'slashing_records', 'TRUNCATE') AS truncate`
      );
      expect(rows[0]).toEqual({delete: false, truncate: false});
    });
  });

  describe("losing the server", () => {
    it("keeps the record of a signature it has returned through a server crash", async () => {
      db = await createTestDatabase(SERVER_URL);
      const node = await startNode(db.store);
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const signed = await sign(node, pubkeys[0], attestation);
      expect(signed.status, signed.text).toBe(200);

      // No clean shutdown, no checkpoint: only what reached the write-ahead log survives
      await crashServer(SERVER_URL);
      await db.reconnect();
      expect((await record(db, `attestation/${pubkeys[0]}`))?.value.entries).toEqual([
        {
          sourceEpoch: String(CURRENT_EPOCH - 1),
          targetEpoch: String(CURRENT_EPOCH),
          signingRoot: toHex(attestation.signingRoot),
        },
      ]);
      // The same signer, on new connections
      const conflicting = await sign(node, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc));
      expect(conflicting.status, conflicting.text).toBe(412);
      const again = await sign(node, pubkeys[0], attestation);
      expect(again.json?.signature).toBe(signed.json.signature);
    }, 30_000);

    it("fails the message, keeps running, and signs again when the server is back", async () => {
      db = await createTestDatabase(SERVER_URL);
      const proxy = await tcpProxy(db.store.host, db.store.port);
      proxies.push(proxy);
      const node = await startNode({...db.store, host: "127.0.0.1", port: proxy.port});
      expect((await sign(node, pubkeys[0], attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2))).status).toBe(200);

      proxy.block();
      const lost = attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1);
      const failed = await sign(node, pubkeys[0], lost);
      expect(failed.status, failed.text).toBe(500);
      expect(failed.json?.signature).toBeUndefined();
      expect((await request(`http://127.0.0.1:${node.apiPort}/upcheck`)).status).toBe(200);
      // Nothing was written for the message that failed
      expect((await record(db, `attestation/${pubkeys[0]}`))?.value.entries.length).toBe(1);

      proxy.unblock();
      const retried = await sign(node, pubkeys[0], lost);
      expect(retried.status, retried.text).toBe(200);
      expect(verifySignature(pubkeys[0], lost, retried.json.signature)).toBe(true);
      expect(log.text()).not.toContain(db.store.password);
    }, 30_000);

    it("refuses to start while the server cannot be reached", async () => {
      db = await createTestDatabase(SERVER_URL);
      const proxy = await tcpProxy(db.store.host, db.store.port);
      proxies.push(proxy);
      proxy.block();
      const error = await bootFailure({...db.store, host: "127.0.0.1", port: proxy.port});
      expect(error.message).toContain(`PostgreSQL store 127.0.0.1:${proxy.port}/${db.store.database}`);
    });
  });

  describe("TLS", () => {
    let ca: string | undefined;

    beforeAll(() => {
      if (POSTGRES_CA_FILE !== undefined) ca = fs.readFileSync(POSTGRES_CA_FILE, "utf8");
    });

    it("does not start when the bundle asks for TLS and the server has none", async (ctx) => {
      if (await serverOffersTls(SERVER_URL)) ctx.skip();
      db = await createTestDatabase(SERVER_URL);
      const unused = "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n";
      const error = await bootFailure({...db.store, tls: {ca: unused}});
      expect(error.message).toContain("The server does not offer TLS");
    });

    it("connects with TLS and binds the login to the server certificate", async () => {
      ca ??= await enableServerTls(SERVER_URL);
      db = await createTestDatabase(SERVER_URL);
      const before = log.lines.length;
      const node = await startNode({...db.store, tls: {ca}});
      // The fixture's and the suite's certificates both name the IP address and `localhost`
      await startNode({...db.store, host: "localhost", tls: {ca}});
      await startNode({...db.store, tls: {ca, serverName: "localhost"}});
      const res = await sign(node, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH));
      expect(res.status, res.text).toBe(200);

      // The server's own view of this role's connections
      const {rows} = await db.admin.query(
        "SELECT s.ssl, s.version FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.usename = $1",
        [db.role]
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row: {ssl: boolean}) => row.ssl)).toBe(true);
      expect(rows[0].version).toBe("TLSv1.3");
      // What the client negotiated: SCRAM with channel binding
      const opened = log.lines.slice(before).filter((line) => line.includes("PostgreSQL connection opened"));
      expect(opened.length).toBeGreaterThan(0);
      expect(opened.every((line) => line.includes('"tls":true') && line.includes('"auth":"SCRAM-SHA-256-PLUS"'))).toBe(
        true
      );
    });

    it("refuses a server whose certificate the bundle's CA did not sign", async () => {
      ca ??= await enableServerTls(SERVER_URL);
      db = await createTestDatabase(SERVER_URL);
      const error = await bootFailure({...db.store, tls: {ca: makeTlsFixture().cert}});
      expect(error.message).toMatch(/self-signed certificate|unable to verify|certificate/);
      expect(error.message).not.toContain("password authentication");
    });

    it("refuses a server certificate for another name", async () => {
      ca ??= await enableServerTls(SERVER_URL);
      db = await createTestDatabase(SERVER_URL);
      const error = await bootFailure({...db.store, tls: {ca, serverName: "db.example.org"}});
      expect(error.message).toContain("does not match certificate's altnames");
    });
  });

  // The built executable: `bundle create`, the `postgres` commands, `start` with and without a forwarder
  describe("executable", () => {
    let fixture: Fixture;
    let signer: SignerProcess | undefined;
    const ENV = {REMOTE_SIGNER_PASSPHRASE: "e2e postgres passphrase"};
    const PASSWORD = "e2e-Database-Passw0rd";

    beforeAll(async () => {
      assertBuildIsFresh();
      fixture = await createFixture();
    });

    afterAll(() => fixture?.cleanup());

    afterEach(async () => {
      await signer?.stop("SIGKILL");
      signer = undefined;
    });

    /** Role, database and bundle made with the CLI only, as the uploader and the administrator would */
    async function provision(name: string, extra: string[] = []): Promise<{bundle: string; outputs: string}> {
      db = await createTestDatabase(SERVER_URL, {init: false});
      const passwordFile = path.join(fixture.dir, `${name}-db-password.txt`);
      const verifierFile = path.join(fixture.dir, `${name}-db-password.scram`);
      fs.writeFileSync(passwordFile, `${PASSWORD}\n`, {mode: 0o600});

      const verifier = await runCli([
        "postgres",
        "scram-verifier",
        "--passwordFile",
        passwordFile,
        "--out",
        verifierFile,
      ]);
      expect(verifier.code, verifier.output).toBe(0);
      expect(fs.statSync(verifierFile).mode & 0o777).toBe(0o600);
      await db.admin.query(`ALTER ROLE "${db.role}" PASSWORD '${fs.readFileSync(verifierFile, "utf8").trim()}'`);

      const sql = await runCli([
        "postgres",
        "init-sql",
        "--genesisStateFile",
        fixture.genesisStateFile,
        "--role",
        db.role,
      ]);
      expect(sql.code, sql.output).toBe(0);
      await db.admin.query(sql.output);

      const bundle = path.join(fixture.dir, `${name}.bundle.json`);
      const created = await runCli(
        [
          "bundle",
          "create",
          "--out",
          bundle,
          "--paramsFile",
          fixture.paramsFile,
          "--genesisStateFile",
          fixture.genesisStateFile,
          "--importKeystores",
          fixture.keystores,
          "--importKeystoresPassword",
          fixture.password,
          "--store.type",
          "postgres",
          "--store.host",
          db.store.host,
          "--store.port",
          String(db.store.port),
          "--store.database",
          db.store.database,
          "--store.user",
          db.role,
          "--store.passwordFile",
          passwordFile,
          ...extra,
        ],
        ENV
      );
      expect(created.code, created.output).toBe(0);
      expect(fs.readFileSync(bundle, "utf8")).not.toContain(PASSWORD);
      return {bundle, outputs: verifier.output + sql.output + created.output};
    }

    function signOver(port: number, message: TestMessage): Promise<TestResponse> {
      return request(`http://127.0.0.1:${port}/api/v1/eth2/sign/${pubkeys[0]}`, {body: message.body});
    }

    it("prints the SQL and refuses to overwrite a verifier", async () => {
      const sql = await runCli(["postgres", "init-sql", "--network", "hoodi", "--role", "signer"]);
      expect(sql.code, sql.output).toBe(0);
      expect(sql.output).toContain('GRANT SELECT, INSERT, UPDATE ON slashing_records TO "signer";');
      const none = await runCli(["postgres", "init-sql", "--role", "signer"]);
      expect(none.code).not.toBe(0);
      expect(none.output).toContain("Exactly one of --network, --genesisValidatorsRoot and --genesisStateFile");

      const passwordFile = path.join(fixture.dir, "overwrite-password.txt");
      const out = path.join(fixture.dir, "overwrite.scram");
      fs.writeFileSync(passwordFile, `${PASSWORD}\n`);
      expect((await runCli(["postgres", "scram-verifier", "--passwordFile", passwordFile, "--out", out])).code).toBe(0);
      const again = await runCli(["postgres", "scram-verifier", "--passwordFile", passwordFile, "--out", out]);
      expect(again.code).not.toBe(0);
      expect(again.output).not.toContain(PASSWORD);
    });

    it("--tee none: signs on a store prepared with the CLI and never prints the password", async () => {
      const {bundle, outputs} = await provision("none");
      signer = await startSigner(["--bundle", bundle, "--port", "0", "--logLevel", "debug"], {env: ENV});
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const res = await signOver(signer.port, message);
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      const stopped = await signer.stop();
      expect(stopped.code, stopped.output).toBe(0);
      expect(stopped.output).toContain("store=postgres");
      expect(outputs + stopped.output).not.toContain(PASSWORD);
      signer = undefined;
    });

    it("--tee mock: reaches the database through the forwarder, on the allowlist only", async () => {
      const tls = makeTlsFixture();
      const {bundle, outputs} = await provision("mock", [
        "--api.tls.cert",
        path.join(tls.dir, "cert.pem"),
        "--api.tls.key",
        path.join(tls.dir, "key.pem"),
        "--api.generateTokens",
      ]);
      const token = /signing: (\S+)/.exec(outputs)?.[1] as string;
      const database = db as TestDatabase;
      const mock = ["--tee", "mock", "--bundle", bundle, "--port", "0", "--logLevel", "debug"];

      // Not on the allowlist: the forwarder refuses the connection and the signer does not start
      const refused = await runCli(["start", ...mock], ENV);
      expect(refused.code, refused.output).not.toBe(0);
      expect(refused.output).toContain("destination is not allowed");
      expect(refused.output).not.toContain(PASSWORD);

      signer = await startSigner([...mock, "--forward.allow", `${database.store.host}:${database.store.port}`], {
        env: ENV,
        ready: FORWARDER_READY,
      });
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const res = await request(`https://127.0.0.1:${signer.port}/api/v1/eth2/sign/${pubkeys[0]}`, {
        ca: tls.cert,
        body: message.body,
        headers: {authorization: `Bearer ${token}`},
      });
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      expect((await record(database, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      const stopped = await signer.stop();
      expect(stopped.output).toContain("store=postgres");
      expect(stopped.output).not.toContain(PASSWORD);
      signer = undefined;
    }, 60_000);
  });
});
