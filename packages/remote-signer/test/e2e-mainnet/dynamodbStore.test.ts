import {randomBytes} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CreateTableCommand,
  CreateTableCommandInput,
  DeleteTableCommand,
  DynamoDBClient,
  GetItemCommand,
  ListTablesCommand,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
  UpdateTableCommand,
} from "@aws-sdk/client-dynamodb";
import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {fromHex, toHex} from "@lodestar/utils";
import {hashToken} from "../../src/api/auth.js";
import {DynamoDbStorePayload, SignerConfig} from "../../src/bundle/types.js";
import {dynamoDbMetaItem, dynamoDbTableDefinition} from "../../src/node/dynamodb.js";
import {SignerNode} from "../../src/node/signerNode.js";
import {TeePlatform} from "../../src/platform/interface.js";
import {NonePlatform} from "../../src/platform/none.js";
import {fakeTimeSources} from "../utils/clock.js";
import {
  CapturedLog,
  DynamoDbFront,
  TEST_CREDENTIALS,
  TEST_REGION,
  awsError,
  captureLogger,
  dynamoDbLocalBackend,
  frontStore,
  startDynamoDbFront,
} from "../utils/dynamodb.js";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  GVR_HEX,
  TestMessage,
  TestResponse,
  attestationMessage,
  blockMessage,
  makeTlsFixture,
  pubkeys,
  request,
  testLaunchConfig,
  testSignerConfig,
  verifySignature,
} from "../utils/node.js";
import {
  FORWARDER_READY,
  Fixture,
  SignerProcess,
  assertBuildIsFresh,
  createFixture,
  runCli,
  startMockSigner,
  startSigner,
} from "../utils/process.js";

// The `dynamodb` store against DynamoDB Local, the emulator AWS publishes. Skipped unless
// REMOTE_SIGNER_TEST_DYNAMODB_ENDPOINT names a disposable instance started with `-sharedDb`:
//
//   docker run -d --name remote-signer-ddb-test -p 127.0.0.1:58000:8000 \
//     amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory -sharedDb
//   REMOTE_SIGNER_TEST_DYNAMODB_ENDPOINT=http://127.0.0.1:58000 \
//     pnpm vitest run --project e2e-mainnet packages/remote-signer/test/e2e-mainnet/dynamodbStore.test.ts
//
// DynamoDB Local speaks plain HTTP and checks no signature. The signer needs TLS in a TEE, so
// the tests put `DynamoDbFront` (test/utils/dynamodb.ts) before it: a TLS server that verifies
// each request's signature as AWS documents and passes the request on unchanged. What AWS's
// access control would refuse is therefore refused by the front here, not by DynamoDB Local.
// The executable tests at the end also need `pnpm build`.

const LOCAL = process.env.REMOTE_SIGNER_TEST_DYNAMODB_ENDPOINT;

describe.skipIf(LOCAL === undefined)("dynamodb store, DynamoDB Local", () => {
  const local = LOCAL as string;
  let admin: DynamoDBClient;
  let front: DynamoDbFront;
  let log: CapturedLog;
  const nodes: SignerNode[] = [];
  const tables: string[] = [];

  beforeAll(async () => {
    // Test plumbing, straight to the emulator: what an administrator does with the AWS CLI
    admin = new DynamoDBClient({region: TEST_REGION, endpoint: local, credentials: TEST_CREDENTIALS});
    front = await startDynamoDbFront({backend: dynamoDbLocalBackend(local), credentials: TEST_CREDENTIALS});
    log = captureLogger();
  });

  afterEach(async () => {
    await Promise.all(nodes.splice(0).map((node) => node.close()));
    front.unblock();
    for (const table of tables.splice(0)) {
      // The definition turns deletion protection on, as it should outside a test
      await admin.send(new UpdateTableCommand({TableName: table, DeletionProtectionEnabled: false})).catch(() => {});
      await admin.send(new DeleteTableCommand({TableName: table})).catch(() => {});
    }
  });

  afterAll(async () => {
    await front?.close();
    admin?.destroy();
  });

  /** The two tables of one store */
  interface TestTables {
    slashingTable: string;
    historyTable: string;
  }

  function tableNames(): TestTables {
    const id = randomBytes(6).toString("hex");
    return {slashingTable: `rs-test-${id}-slashing`, historyTable: `rs-test-${id}-history`};
  }

  /** Two new tables, made from what `dynamodb table-json` and `dynamodb meta-json` print */
  async function createTables(opts: {meta?: boolean; root?: string} = {}): Promise<TestTables> {
    const names = tableNames();
    tables.push(names.slashingTable, names.historyTable);
    for (const [role, name] of [
      ["slashing", names.slashingTable],
      ["history", names.historyTable],
    ] as const) {
      await admin.send(
        new CreateTableCommand(dynamoDbTableDefinition(role, name) as unknown as CreateTableCommandInput)
      );
    }
    if (opts.meta !== false) await putMeta(names.slashingTable, opts.root ?? GVR_HEX);
    return names;
  }

  /** What a bundle would carry for these tables behind the front */
  function storeOf(names: TestTables, overrides: Partial<DynamoDbStorePayload> = {}): DynamoDbStorePayload {
    return frontStore(front, {...names, ...overrides});
  }

  /** The same tables on DynamoDB Local itself, over plain HTTP */
  function directStoreOf(names: TestTables): DynamoDbStorePayload {
    return {type: "dynamodb", region: TEST_REGION, ...names, endpoint: local, credentials: TEST_CREDENTIALS};
  }

  async function putMeta(table: string, root: string): Promise<void> {
    const input = (await dynamoDbMetaItem(table, fromHex(root))) as {
      Item: Record<string, {S?: string; N?: string; B?: string}>;
      ConditionExpression: string;
    };
    const item = Object.fromEntries(
      // The AWS CLI takes binary values as base64, the SDK as bytes
      Object.entries(input.Item).map(([name, value]) => [
        name,
        value.B === undefined ? value : {B: Buffer.from(value.B, "base64")},
      ])
    );
    await admin.send(
      new PutItemCommand({TableName: table, Item: item as never, ConditionExpression: input.ConditionExpression})
    );
  }

  async function record(table: string, key: string): Promise<{version: string; value: any} | null> {
    const {Item: item} = await admin.send(
      new GetItemCommand({TableName: table, Key: {pk: {S: key}, sk: {S: "record"}}, ConsistentRead: true})
    );
    if (item === undefined) return null;
    return {version: item.v.N as string, value: JSON.parse(Buffer.from(item.d.B as Uint8Array).toString())};
  }

  /** Partition key and sort key of every item of a table */
  async function allKeys(table: string): Promise<string[]> {
    const {Items: items} = await admin.send(new ScanCommand({TableName: table, ConsistentRead: true}));
    return (items ?? []).map((item) => `${item.pk.S} ${item.sk.S}`);
  }

  async function historyNames(table: string): Promise<string[]> {
    const {Items: items} = await admin.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: "pk = :pk",
        ExpressionAttributeValues: {":pk": {S: "history"}},
        ConsistentRead: true,
      })
    );
    return (items ?? []).map((item) => item.sk.S as string);
  }

  async function startNode(
    store: DynamoDbStorePayload,
    config: Partial<SignerConfig> = {},
    retentionDays = 0
  ): Promise<SignerNode> {
    const node = await SignerNode.init({
      launch: testLaunchConfig({history: {enabled: true, retentionDays}}),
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

  async function bootFailure(
    store: DynamoDbStorePayload,
    config: Partial<SignerConfig> = {},
    retentionDays = 0
  ): Promise<Error> {
    try {
      await startNode(store, config, retentionDays);
    } catch (e) {
      return e as Error;
    }
    throw new Error("Expected the signer to refuse to start");
  }

  function sign(node: SignerNode, pubkey: string, message: TestMessage): Promise<TestResponse> {
    return request(`http://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkey}`, {body: message.body});
  }

  describe("signing", () => {
    it("starts on tables an administrator prepared, signs, and writes the record and the history apart", async () => {
      const names = await createTables();
      const node = await startNode(storeOf(names));
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const block = blockMessage(CURRENT_SLOT);
      for (const message of [attestation, block]) {
        const res = await sign(node, pubkeys[0], message);
        expect(res.status, res.text).toBe(200);
        expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      }

      const attested = await record(names.slashingTable, `attestation/${pubkeys[0]}`);
      expect(attested?.version).toBe("1");
      expect(attested?.value.entries).toEqual([
        {
          sourceEpoch: String(CURRENT_EPOCH - 1),
          targetEpoch: String(CURRENT_EPOCH),
          signingRoot: toHex(attestation.signingRoot),
        },
      ]);
      expect((await record(names.slashingTable, `block/${pubkeys[0]}`))?.value.entries).toEqual([
        {slot: String(CURRENT_SLOT), signingRoot: toHex(block.signingRoot)},
      ]);

      // History is flushed at shutdown, into its own table
      await stop(node);
      expect((await historyNames(names.historyTable)).length).toBeGreaterThan(0);
      // Neither table holds an item of the other kind
      expect(await historyNames(names.slashingTable)).toEqual([]);
      expect(await allKeys(names.historyTable)).toEqual(
        (await historyNames(names.historyTable)).map((name) => `history ${name}`)
      );
      expect((await allKeys(names.slashingTable)).sort()).toEqual(
        [`attestation/${pubkeys[0]} record`, `block/${pubkeys[0]} record`, "meta record"].sort()
      );
    });

    it("after a restart refuses what conflicts and signs the identical message again without a write", async () => {
      const names = await createTables();
      const store = storeOf(names);
      const attestation = attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2);
      const block = blockMessage(CURRENT_SLOT);

      const first = await startNode(store);
      const signedAttestation = await sign(first, pubkeys[0], attestation);
      const signedBlock = await sign(first, pubkeys[0], block);
      expect(signedAttestation.status, signedAttestation.text).toBe(200);
      expect(signedBlock.status, signedBlock.text).toBe(200);
      await stop(first);

      // A new signer: nothing is remembered but what the table holds
      const second = await startNode(store);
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
      expect((await sign(second, pubkeys[0], block)).json.signature).toBe(signedBlock.json.signature);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      expect((await record(names.slashingTable, `block/${pubkeys[0]}`))?.version).toBe("1");
    });

    it("two signers on one store sign at most one of many conflicting attestations and blocks", async () => {
      const names = await createTables();
      const store = storeOf(names);
      const signers = [await startNode(store), await startNode(store)];
      for (const [kind, messages] of [
        [
          "attestation",
          Array.from({length: 20}, (_, i) => attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0x10 + i)),
        ],
        ["block", Array.from({length: 20}, (_, i) => blockMessage(CURRENT_SLOT, 0x10 + i))],
      ] as const) {
        const responses = await Promise.all(messages.map((message, i) => sign(signers[i % 2], pubkeys[1], message)));
        const signed = responses.filter((res) => res.status === 200);
        expect(signed.length, kind).toBe(1);
        // A signer that keeps losing the compare-and-swap gives up with 500: it never signs
        expect(responses.filter((res) => res.status !== 200).every((res) => [412, 500].includes(res.status))).toBe(
          true
        );
        const stored = await record(names.slashingTable, `${kind}/${pubkeys[1]}`);
        expect(stored?.value.entries.length).toBe(1);
        const winner = messages[responses.findIndex((res) => res.status === 200)];
        expect(stored?.value.entries[0].signingRoot).toBe(toHex(winner.signingRoot));
      }
    });

    it("two signers on one store both sign the identical attestation, from one record", async () => {
      const names = await createTables();
      const store = storeOf(names);
      const signers = [await startNode(store), await startNode(store)];
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const responses = await Promise.all(
        Array.from({length: 10}, (_, i) => sign(signers[i % 2], pubkeys[0], message))
      );
      expect(responses.map((res) => res.status)).toEqual(new Array(10).fill(200));
      expect(new Set(responses.map((res) => res.json.signature)).size).toBe(1);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");
    });

    it("on a trusted host signs over plain HTTP to DynamoDB Local on a loopback address, without the front", async () => {
      const names = await createTables();
      const before = front.requests.length;
      const node = await startNode(directStoreOf(names));
      const res = await sign(node, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH));
      expect(res.status, res.text).toBe(200);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      expect(front.requests.length).toBe(before);
    });
  });

  describe("boot checks", () => {
    it("change neither table, also when the signer will prune history and when history is there", async () => {
      const names = await createTables();
      const store = storeOf(names);
      const first = await startNode(store);
      expect((await sign(first, pubkeys[0], blockMessage(CURRENT_SLOT))).status).toBe(200);
      await stop(first);
      const before = [await allKeys(names.slashingTable), await allKeys(names.historyTable)];
      expect(before[1].length).toBe(1);

      // A retention makes the signer check the permission to delete as well.
      // DynamoDB Local refuses both conditional writes for their condition, as the checks need.
      const requestsBefore = front.requests.length;
      const second = await startNode(store, {}, 30);
      const checks = front.requests.slice(requestsBefore, requestsBefore + 7);
      expect(checks.map((r) => `${r.operation} ${r.table} ${r.status}`)).toEqual([
        `DescribeTable ${names.slashingTable} 200`,
        `DescribeTable ${names.historyTable} 200`,
        `GetItem ${names.slashingTable} 200`,
        `PutItem ${names.slashingTable} 400`,
        `Query ${names.historyTable} 200`,
        `PutItem ${names.historyTable} 400`,
        `DeleteItem ${names.historyTable} 400`,
      ]);
      expect([await allKeys(names.slashingTable), await allKeys(names.historyTable)]).toEqual(before);
      expect((await record(names.slashingTable, "meta"))?.version).toBe("1");
      await stop(second);
    });
  });

  describe("in a TEE", () => {
    const SIGNING_TOKEN = "s".repeat(43);
    let tls: ReturnType<typeof makeTlsFixture>;

    beforeAll(() => {
      tls = makeTlsFixture();
    });

    afterAll(() => fs.rmSync(tls.dir, {recursive: true, force: true}));

    function startInTee(store: DynamoDbStorePayload, platform: TeePlatform): Promise<SignerNode> {
      return SignerNode.init({
        launch: testLaunchConfig({tee: "nitro"}),
        config: testSignerConfig({
          store,
          api: {tls: {cert: tls.cert, key: tls.key}, auth: {signing: [hashToken(SIGNING_TOKEN)]}},
        }),
        logger: log.logger,
        platform,
        // Time from a quorum of operators, as every TEE: stand-ins that answer from this machine's clock
        clock: {createTimeSource: fakeTimeSources().create},
      }).then((node) => {
        nodes.push(node);
        return node;
      });
    }

    it("a signer whose host is not trusted boots and signs, with every store connection dialled by the platform", async () => {
      const names = await createTables();
      // What a TEE's platform says of itself
      const platform = Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false});
      const dial = platform.dial.bind(platform);
      const dialed: string[] = [];
      platform.dial = (host, port) => {
        dialed.push(`${host}:${port}`);
        return dial(host, port);
      };
      const connectionsBefore = front.connections;

      const node = await startInTee(storeOf(names), platform);
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const signRequest = (m: TestMessage): Promise<TestResponse> =>
        request(`https://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkeys[0]}`, {
          body: m.body,
          ca: tls.cert,
          headers: {authorization: `Bearer ${SIGNING_TOKEN}`},
        });
      const res = await signRequest(message);
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      expect((await signRequest(attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc))).status).toBe(412);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");

      expect(new Set(dialed)).toEqual(new Set([`127.0.0.1:${front.port}`]));
      expect(front.connections - connectionsBefore).toBe(dialed.length);
    });

    it("refuses the plaintext endpoint of DynamoDB Local itself", async () => {
      const names = await createTables();
      const platform = Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false});
      await expect(startInTee(directStoreOf(names), platform)).rejects.toThrow(
        "Store type dynamodb needs an https endpoint with --tee nitro"
      );
    });
  });

  describe("refusing to start", () => {
    it("without the tables, and creates none", async () => {
      const names = tableNames();
      const error = await bootFailure(storeOf(names));
      expect(error.message).toContain(
        `DynamoDB table ${names.slashingTable} does not exist in ${TEST_REGION} at ${front.endpoint}`
      );
      expect(error.message).toContain("remote-signer dynamodb table-json");
      const existing = (await admin.send(new ListTablesCommand({}))).TableNames ?? [];
      expect(existing).not.toContain(names.slashingTable);
      expect(existing).not.toContain(names.historyTable);
    });

    it("with the slashing table but no history table, and creates none", async () => {
      const names = await createTables();
      const missing = tableNames().historyTable;
      const error = await bootFailure(storeOf(names, {historyTable: missing}));
      expect(error.message).toContain(`DynamoDB table ${missing} does not exist`);
      expect((await admin.send(new ListTablesCommand({}))).TableNames ?? []).not.toContain(missing);
    });

    it("with one table for both, under the same name or under two names DynamoDB Local takes for one", async () => {
      const names = await createTables();
      const same = await bootFailure({...storeOf(names), historyTable: names.slashingTable});
      expect(same.message).toContain("The dynamodb store needs two tables");
      // DynamoDB Local ignores letter case in table names; the service does not
      const otherCase = await bootFailure({...storeOf(names), historyTable: names.slashingTable.toUpperCase()});
      expect(otherCase.message).toContain("The dynamodb store needs two tables");
    });

    it("on a history table with another key schema", async () => {
      const names = await createTables();
      const wrong = `${names.historyTable}-wrong`;
      tables.push(wrong);
      await admin.send(
        new CreateTableCommand({
          TableName: wrong,
          KeySchema: [{AttributeName: "id", KeyType: "HASH"}],
          AttributeDefinitions: [{AttributeName: "id", AttributeType: "S"}],
          BillingMode: "PAY_PER_REQUEST",
        })
      );
      const error = await bootFailure(storeOf(names, {historyTable: wrong}));
      expect(error.message).toContain(`DynamoDB table ${wrong} has the key schema id (HASH, S)`);
      const swapped = await bootFailure(storeOf(names, {slashingTable: wrong, historyTable: names.slashingTable}));
      expect(swapped.message).toContain(`DynamoDB table ${wrong} has the key schema id (HASH, S)`);
    });

    it("on a slashing table without a network binding, and does not create one", async () => {
      const names = await createTables({meta: false});
      const error = await bootFailure(storeOf(names));
      expect(error.message).toContain(`DynamoDB table ${names.slashingTable} has no meta record for a network`);
      expect(await record(names.slashingTable, "meta")).toBeNull();
    });

    it("with the two table names the wrong way round", async () => {
      const names = await createTables();
      const error = await bootFailure(
        storeOf(names, {slashingTable: names.historyTable, historyTable: names.slashingTable})
      );
      // The table given as the slashing table has no network binding: it is the history table
      expect(error.message).toContain(`DynamoDB table ${names.historyTable} has no meta record for a network`);
      expect(await allKeys(names.historyTable)).toEqual([]);
    });

    it("on a store of another network", async () => {
      const names = await createTables({root: `0x${"99".repeat(32)}`});
      const error = await bootFailure(storeOf(names));
      expect(error.message).toContain("different genesisValidatorsRoot");
    });

    it("with an access key the endpoint does not know or a wrong secret, without printing either secret", async () => {
      const names = await createTables();
      const wrongSecret = "not-the/Secret+Access/Key0123456789abcde";
      const unknown = await bootFailure(
        storeOf(names, {credentials: {...TEST_CREDENTIALS, accessKeyId: "AKIAUNKNOWNKEY000000"}})
      );
      expect(unknown.message).toContain("DynamoDB refused the store's access key ...0000 (UnrecognizedClientException");
      const mismatch = await bootFailure(
        storeOf(names, {credentials: {...TEST_CREDENTIALS, secretAccessKey: wrongSecret}})
      );
      expect(mismatch.message).toContain("(InvalidSignatureException");
      for (const text of [unknown.message, mismatch.message, mismatch.stack ?? "", log.text()]) {
        expect(text).not.toContain(wrongSecret);
        expect(text).not.toContain(TEST_CREDENTIALS.secretAccessKey);
      }
    });

    it("when the key lacks a permission: at start, not at the first signature or the first lost segment", async () => {
      const names = await createTables();
      const store = storeOf(names);
      try {
        // May read but not write
        front.deny = new Set(["dynamodb:PutItem"]);
        const readOnly = await bootFailure(store);
        expect(readOnly.message).toContain(`is not allowed dynamodb:PutItem on table ${names.slashingTable}`);

        // May write records but not history
        front.deny = new Set();
        front.intercept = (operation, body) =>
          operation === "PutItem" && body.includes(`"${names.historyTable}"`)
            ? awsError(400, "AccessDeniedException", "User is not authorized to perform: dynamodb:PutItem")
            : undefined;
        const noHistory = await bootFailure(store);
        expect(noHistory.message).toContain(`is not allowed dynamodb:PutItem on table ${names.historyTable}`);
        front.intercept = null;

        // May not delete history: only a signer that prunes it needs that
        front.deny = new Set(["dynamodb:DeleteItem"]);
        const noDelete = await bootFailure(store, {}, 30);
        expect(noDelete.message).toContain(`is not allowed dynamodb:DeleteItem on table ${names.historyTable}`);
        await startNode(store);
      } finally {
        front.deny = new Set();
        front.intercept = null;
      }
      // None of the checks wrote anything
      expect(await allKeys(names.slashingTable)).toEqual(["meta record"]);
      expect((await record(names.slashingTable, "meta"))?.version).toBe("1");
      expect(await allKeys(names.historyTable)).toEqual([]);
    });

    it("when the endpoint's certificate is not from the bundle's roots", async () => {
      const names = await createTables();
      const stranger = makeTlsFixture();
      const error = await bootFailure(storeOf(names, {ca: stranger.cert}));
      fs.rmSync(stranger.dir, {recursive: true, force: true});
      expect(error.message).toMatch(/self-signed certificate|unable to verify/);
      // And without roots in the bundle the ones built into Node.js apply: they do not know the front either
      const builtIn = await bootFailure(storeOf(names, {ca: undefined}));
      expect(builtIn.message).toMatch(/self-signed certificate|unable to verify/);
    });
  });

  describe("losing the endpoint", () => {
    it("fails the message, keeps running, and signs again when the endpoint is back", async () => {
      const names = await createTables();
      const node = await startNode(storeOf(names));
      expect((await sign(node, pubkeys[0], attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2))).status).toBe(200);

      front.block();
      const lost = attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1);
      const failed = await sign(node, pubkeys[0], lost);
      expect(failed.status, failed.text).toBe(500);
      expect(failed.json?.signature).toBeUndefined();
      expect((await request(`http://127.0.0.1:${node.apiPort}/upcheck`)).status).toBe(200);
      // Nothing was written for the message that failed
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.value.entries.length).toBe(1);

      front.unblock();
      const retried = await sign(node, pubkeys[0], lost);
      expect(retried.status, retried.text).toBe(200);
      expect(verifySignature(pubkeys[0], lost, retried.json.signature)).toBe(true);
      expect(log.text()).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    }, 30_000);

    it("refuses to start while the endpoint cannot be reached", async () => {
      const names = await createTables();
      front.block();
      const error = await bootFailure(storeOf(names));
      expect(error.message).toContain(
        `DynamoDB store ${front.endpoint}, table ${names.slashingTable}: DescribeTable failed`
      );
    }, 30_000);
  });

  // The built executable: the `dynamodb` commands, `bundle create`, `start` with and without a forwarder
  describe("executable", () => {
    let fixture: Fixture;
    let signer: SignerProcess | undefined;
    let caFile: string;
    let secretFile: string;
    const ENV = {REMOTE_SIGNER_PASSPHRASE: "e2e dynamodb passphrase"};

    beforeAll(async () => {
      assertBuildIsFresh();
      fixture = await createFixture();
      caFile = path.join(fixture.dir, "store-ca.pem");
      secretFile = path.join(fixture.dir, "secret-access-key.txt");
      fs.writeFileSync(caFile, front.ca);
      fs.writeFileSync(secretFile, `${TEST_CREDENTIALS.secretAccessKey}\n`, {mode: 0o600});
    });

    afterAll(() => fixture?.cleanup());

    afterEach(async () => {
      await signer?.stop("SIGKILL");
      signer = undefined;
    });

    /** Tables and bundle made with the CLI's output only, as the administrator and the bundle builder would */
    async function provision(
      name: string,
      extra: string[] = []
    ): Promise<{names: TestTables; bundle: string; outputs: string}> {
      const names = tableNames();
      tables.push(names.slashingTable, names.historyTable);
      let outputs = "";
      for (const flag of ["--slashingTable", "--historyTable"] as const) {
        const table = flag === "--slashingTable" ? names.slashingTable : names.historyTable;
        const definition = await runCli(["dynamodb", "table-json", flag, table]);
        expect(definition.code, definition.output).toBe(0);
        expect(JSON.parse(definition.output).TableName).toBe(table);
        await admin.send(new CreateTableCommand(JSON.parse(definition.output)));
        outputs += definition.output;
      }
      const meta = await runCli([
        "dynamodb",
        "meta-json",
        "--slashingTable",
        names.slashingTable,
        "--genesisStateFile",
        fixture.genesisStateFile,
      ]);
      expect(meta.code, meta.output).toBe(0);
      const item = JSON.parse(meta.output);
      // The SDK takes binary values as bytes where the AWS CLI takes base64
      item.Item.d = {B: Buffer.from(item.Item.d.B, "base64")};
      await admin.send(new PutItemCommand(item));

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
          "dynamodb",
          "--store.region",
          TEST_REGION,
          "--store.slashingTable",
          names.slashingTable,
          "--store.historyTable",
          names.historyTable,
          "--store.endpoint",
          front.endpoint,
          "--store.ca",
          caFile,
          "--store.accessKeyId",
          TEST_CREDENTIALS.accessKeyId,
          "--store.secretAccessKeyFile",
          secretFile,
          ...extra,
        ],
        ENV
      );
      expect(created.code, created.output).toBe(0);
      expect(fs.readFileSync(bundle, "utf8")).not.toContain(TEST_CREDENTIALS.secretAccessKey);
      return {names, bundle, outputs: outputs + meta.output + created.output};
    }

    it("bundle create refuses one table for records and history", async () => {
      const created = await runCli(
        [
          "bundle",
          "create",
          "--out",
          path.join(fixture.dir, "one-table.bundle.json"),
          "--store.type",
          "dynamodb",
          "--store.region",
          TEST_REGION,
          "--store.slashingTable",
          "one-table",
          "--store.historyTable",
          "one-table",
          "--store.accessKeyId",
          TEST_CREDENTIALS.accessKeyId,
          "--store.secretAccessKeyFile",
          secretFile,
        ],
        ENV
      );
      expect(created.code).not.toBe(0);
      expect(created.output).toContain("store.historyTable must be another table than store.slashingTable");
      expect(created.output).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    });

    it("--tee none: signs on a store prepared with the CLI, prunes history, and never prints the secret", async () => {
      const {names, bundle, outputs} = await provision("none");
      signer = await startSigner(
        ["--bundle", bundle, "--port", "0", "--logLevel", "debug", "--history.retention", "30"],
        {env: ENV}
      );
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const res = await request(`http://127.0.0.1:${signer.port}/api/v1/eth2/sign/${pubkeys[0]}`, {
        body: message.body,
      });
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      const stopped = await signer.stop();
      signer = undefined;
      expect(stopped.code, stopped.output).toBe(0);
      expect(stopped.output).toContain("store=dynamodb");
      expect(stopped.output).toContain(`storeEndpoint=${front.endpoint}`);
      expect(stopped.output).toContain(`storeSlashingTable=${names.slashingTable}`);
      expect(stopped.output).toContain(`storeHistoryTable=${names.historyTable}`);
      expect(stopped.output).toContain("DynamoDB store endpoint=");
      expect((await historyNames(names.historyTable)).length).toBe(1);
      expect(outputs + stopped.output).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    }, 60_000);

    it("--tee mock: reaches the store through the forwarder", async () => {
      const tls = makeTlsFixture();
      const {names, bundle, outputs} = await provision("mock", [
        "--api.tls.cert",
        path.join(tls.dir, "cert.pem"),
        "--api.tls.key",
        path.join(tls.dir, "key.pem"),
        "--api.generateTokens",
      ]);
      const token = /signing: (\S+)/.exec(outputs)?.[1] as string;
      signer = await startMockSigner(["--bundle", bundle, "--port", "0", "--logLevel", "debug"], {
        env: ENV,
        ready: FORWARDER_READY,
      });
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const res = await request(`https://127.0.0.1:${signer.port}/api/v1/eth2/sign/${pubkeys[0]}`, {
        ca: tls.cert,
        body: message.body,
        headers: {authorization: `Bearer ${token}`},
      });
      fs.rmSync(tls.dir, {recursive: true, force: true});
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      expect((await record(names.slashingTable, `attestation/${pubkeys[0]}`))?.version).toBe("1");
      const stopped = await signer.stop();
      signer = undefined;
      expect(stopped.output).toContain("store=dynamodb");
      expect(stopped.output).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    }, 60_000);
  });
});
