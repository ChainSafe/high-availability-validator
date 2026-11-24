import fs from "node:fs";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {META_KEY, initSlashingStore} from "@lodestar/signer";
import {DYNAMODB_TABLE_SCHEMA} from "@lodestar/signer/slashingStore/stores/dynamodb";
import {fromHex} from "@lodestar/utils";
import {hashToken} from "../../../src/api/auth.js";
import {DynamoDbStorePayload} from "../../../src/bundle/types.js";
import {
  HISTORY_PARTITION_KEY,
  dynamoDbMetaItem,
  dynamoDbStorePolicy,
  dynamoDbTableDefinition,
} from "../../../src/node/dynamodb.js";
import {resolveDynamoDbEndpoint} from "../../../src/node/dynamodbEndpoint.js";
import {SignerNode} from "../../../src/node/signerNode.js";
import {Stores, createStores, describeStore} from "../../../src/node/stores.js";
import {TeePlatform} from "../../../src/platform/interface.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {fakeTimeSources} from "../../utils/clock.js";
import {
  CapturedLog,
  DynamoDbFront,
  Item,
  MemoryDynamoDb,
  TEST_CREDENTIALS,
  awsError,
  captureLogger,
  frontStore,
  memoryDynamoDb,
  startDynamoDbFront,
} from "../../utils/dynamodb.js";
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
} from "../../utils/node.js";

const TABLE = "signer-test";
const ROOT = fromHex(GVR_HEX);

/** A platform that records every dial. `redirect`: where the connections really go. */
function recordingPlatform(redirect?: {host: string; port: number}): TeePlatform & {dialed: string[]} {
  const none = new NonePlatform();
  const dial = none.dial.bind(none);
  const dialed: string[] = [];
  return Object.assign(none, {
    dialed,
    dial: (host: string, port: number) => {
      dialed.push(`${host}:${port}`);
      return redirect === undefined ? dial(host, port) : dial(redirect.host, redirect.port);
    },
  });
}

/** What a TEE's platform says of itself, on this machine's sockets */
function untrustedPlatform(): TeePlatform {
  return Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false});
}

describe("dynamodb store", () => {
  let memory: MemoryDynamoDb;
  let front: DynamoDbFront;
  let log: CapturedLog;
  const opened: Stores[] = [];
  const fronts: DynamoDbFront[] = [];

  beforeEach(async () => {
    memory = memoryDynamoDb();
    front = await startDynamoDbFront({backend: memory.backend, credentials: TEST_CREDENTIALS});
    fronts.push(front);
    log = captureLogger();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(opened.splice(0).map((stores) => stores.release()));
    await Promise.all(fronts.splice(0).map((f) => f.close()));
  });

  /** A table as the administrator's two commands leave it */
  async function prepare(table = TABLE, root = ROOT): Promise<void> {
    memory.createTable(table);
    memory.put(table, (await dynamoDbMetaItem(table, root)).Item as Item);
  }

  async function open(
    store: Partial<DynamoDbStorePayload> = {},
    opts: {platform?: Pick<TeePlatform, "name" | "hostTrusted" | "dial">; dangerouslyInsecure?: boolean} = {}
  ): Promise<Stores> {
    const stores = await createStores(frontStore(front, store), {
      platform: opts.platform ?? new NonePlatform(),
      dangerouslyInsecure: opts.dangerouslyInsecure ?? false,
      logger: log.logger,
    });
    opened.push(stores);
    return stores;
  }

  async function initFailure(store: Partial<DynamoDbStorePayload> = {}): Promise<Error> {
    const stores = await open(store);
    try {
      await stores.init(ROOT);
    } catch (e) {
      return e as Error;
    }
    throw new Error("Expected the store to refuse");
  }

  describe("what the administrator's commands print", () => {
    it("the table definition carries the store classes' key schema", () => {
      expect(dynamoDbTableDefinition(TABLE)).toEqual({
        TableName: TABLE,
        KeySchema: DYNAMODB_TABLE_SCHEMA.KeySchema,
        AttributeDefinitions: DYNAMODB_TABLE_SCHEMA.AttributeDefinitions,
        BillingMode: "PAY_PER_REQUEST",
        DeletionProtectionEnabled: true,
      });
      expect(() => dynamoDbTableDefinition("arn:aws:dynamodb:eu-west-1:111122223333:table/x")).toThrow("table name");
    });

    it("the meta item is the item the store class itself writes on a new table", async () => {
      memory.createTable(TABLE);
      const stores = await open();
      await initSlashingStore(stores.slashing, ROOT);
      const written = memory.tables.get(TABLE)?.items.get(`${META_KEY}\u0000record`);
      const printed = await dynamoDbMetaItem(TABLE, ROOT);
      expect(printed.Item).toEqual(written);
      expect(printed.ConditionExpression).toBe("attribute_not_exists(pk)");
      expect(printed.TableName).toBe(TABLE);
    });

    it("the policy's history partition key is the one the history class writes under", async () => {
      await prepare();
      const stores = await open();
      await stores.history.append(7, "ab".repeat(8), new Uint8Array([1]));
      const partitionKeys = Array.from(memory.tables.get(TABLE)?.items.values() ?? []).map((item) => item.pk.S);
      expect(partitionKeys.sort()).toEqual([HISTORY_PARTITION_KEY, META_KEY].sort());
    });

    it("one table: records cannot be deleted, listing and deleting is confined to the history partition", () => {
      const policy = dynamoDbStorePolicy({region: "eu-west-1", accountId: "111122223333", slashingTable: TABLE});
      const arn = `arn:aws:dynamodb:eu-west-1:111122223333:table/${TABLE}`;
      expect(policy).toEqual({
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "SignerStore",
            Effect: "Allow",
            Action: ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
            Resource: arn,
          },
          {
            Sid: "SignerHistory",
            Effect: "Allow",
            Action: ["dynamodb:Query", "dynamodb:DeleteItem"],
            Resource: arn,
            Condition: {
              "ForAllValues:StringEquals": {"dynamodb:LeadingKeys": ["history"]},
              Null: {"dynamodb:LeadingKeys": "false"},
            },
          },
        ],
      });
    });

    it("two tables: the slashing table gets no Query and no DeleteItem", () => {
      const policy = dynamoDbStorePolicy({
        region: "us-gov-west-1",
        accountId: "111122223333",
        slashingTable: "records",
        historyTable: "history",
        pruneHistory: false,
      }) as {Statement: {Action: string[]; Resource: string}[]};
      expect(policy.Statement).toEqual([
        {
          Sid: "SignerSlashingRecords",
          Effect: "Allow",
          Action: ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
          Resource: "arn:aws-us-gov:dynamodb:us-gov-west-1:111122223333:table/records",
        },
        {
          Sid: "SignerHistory",
          Effect: "Allow",
          Action: ["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query"],
          Resource: "arn:aws-us-gov:dynamodb:us-gov-west-1:111122223333:table/history",
        },
      ]);
      expect(() => dynamoDbStorePolicy({region: "eu-west-1", accountId: "1234", slashingTable: TABLE})).toThrow(
        "12 digits"
      );
    });
  });

  describe("endpoint", () => {
    it("is the bundle's, or the Region's public one", () => {
      expect(resolveDynamoDbEndpoint({region: "eu-west-1"})).toEqual({
        url: "https://dynamodb.eu-west-1.amazonaws.com",
        tls: true,
        host: "dynamodb.eu-west-1.amazonaws.com",
        port: 443,
      });
      expect(resolveDynamoDbEndpoint({region: "us-gov-west-1"}).host).toBe("dynamodb.us-gov-west-1.amazonaws.com");
      expect(resolveDynamoDbEndpoint({region: "cn-north-1"}).host).toBe("dynamodb.cn-north-1.amazonaws.com.cn");
      expect(resolveDynamoDbEndpoint({region: "eusc-de-east-1"}).host).toBe("dynamodb.eusc-de-east-1.amazonaws.eu");
      expect(() => resolveDynamoDbEndpoint({region: "us-iso-east-1"})).toThrow("set store.endpoint");
      expect(resolveDynamoDbEndpoint({region: "eu-west-1", endpoint: "http://127.0.0.1:8000"})).toEqual({
        url: "http://127.0.0.1:8000",
        tls: false,
        host: "127.0.0.1",
        port: 8000,
      });
      expect(resolveDynamoDbEndpoint({region: "eu-west-1", endpoint: "https://[::1]:8443"}).host).toBe("::1");
    });

    it("the start-up log line names the endpoint and the table, never the credentials", () => {
      const described = describeStore(frontStore(front));
      expect(described).toEqual({store: "dynamodb", storeEndpoint: front.endpoint, storeTable: TABLE});
    });
  });

  describe("connections", () => {
    it("opens every connection with platform.dial and signs with the bundle's key, whatever the environment says", async () => {
      await prepare();
      // What the AWS SDK would read if the store left anything to its defaults
      const hostileDir = fs.mkdtempSync("/tmp/remote-signer-aws-");
      const hostile = `${hostileDir}/config`;
      fs.writeFileSync(
        hostile,
        "[default]\nregion = us-west-2\nendpoint_url = http://127.0.0.1:1\n" +
          "aws_access_key_id = AKIAFROMTHEFILE00000\naws_secret_access_key = from-the-file\n"
      );
      for (const [name, value] of Object.entries({
        AWS_ACCESS_KEY_ID: "AKIAFROMTHEENV000000",
        AWS_SECRET_ACCESS_KEY: "from-the-environment",
        AWS_SESSION_TOKEN: "from-the-environment",
        AWS_REGION: "us-west-2",
        AWS_DEFAULT_REGION: "us-west-2",
        AWS_ENDPOINT_URL: "http://127.0.0.1:1",
        AWS_ENDPOINT_URL_DYNAMODB: "http://127.0.0.1:1",
        AWS_USE_FIPS_ENDPOINT: "true",
        AWS_USE_DUALSTACK_ENDPOINT: "true",
        AWS_ENABLE_ENDPOINT_DISCOVERY: "true",
        AWS_ACCOUNT_ID_ENDPOINT_MODE: "required",
        AWS_DEFAULTS_MODE: "auto",
        AWS_CONFIG_FILE: hostile,
        AWS_SHARED_CREDENTIALS_FILE: hostile,
      })) {
        vi.stubEnv(name, value);
      }

      const platform = recordingPlatform();
      const stores = await open({}, {platform});
      await stores.init(ROOT);
      const version = await stores.slashing.put("block/0xaa", new Uint8Array([1]), null);
      expect(version).toBe("1");
      expect((await stores.slashing.get("block/0xaa")).record?.version).toBe("1");
      await stores.history.append(3, "cd".repeat(8), new Uint8Array([2]));

      // Each connection the endpoint accepted is one the platform dialled, to the bundle's endpoint
      expect(platform.dialed.length).toBeGreaterThan(0);
      expect(new Set(platform.dialed)).toEqual(new Set([`127.0.0.1:${front.port}`]));
      expect(front.connections).toBe(platform.dialed.length);
      // The front recomputed every signature with the bundle's secret: none was refused
      expect(front.requests.length).toBeGreaterThan(6);
      expect(new Set(front.requests.map((r) => r.accessKeyId))).toEqual(new Set([TEST_CREDENTIALS.accessKeyId]));
      expect(front.requests.filter((r) => r.status !== 200).map((r) => r.operation)).toEqual(["PutItem"]);
      fs.rmSync(hostileDir, {recursive: true, force: true});
    });

    it("without an endpoint in the bundle, dials the Region's public name and requires its certificate", async () => {
      // A Region that does not exist: a connection that went around the platform would find no such host
      const region = "eu-test-9";
      const named = await startDynamoDbFront({
        backend: memory.backend,
        credentials: TEST_CREDENTIALS,
        region,
        names: `DNS:dynamodb.${region}.amazonaws.com`,
      });
      fronts.push(named);
      await prepare();
      const platform = recordingPlatform({host: "127.0.0.1", port: named.port});
      const store = {region, endpoint: undefined, ca: named.ca};
      const stores = await open(store, {platform});
      await stores.init(ROOT);
      expect(new Set(platform.dialed)).toEqual(new Set([`dynamodb.${region}.amazonaws.com:443`]));

      // The untrusted side connects the signer to the same server for another name: refused
      const other = await open({...store, region: "eu-test-8"}, {platform});
      await expect(other.init(ROOT)).rejects.toThrow(/altnames|does not match/);
    });

    it("refuses an endpoint whose certificate the bundle's roots did not sign", async () => {
      await prepare();
      const stranger = makeTlsFixture();
      const error = await initFailure({ca: stranger.cert});
      fs.rmSync(stranger.dir, {recursive: true, force: true});
      expect(error.message).toContain(`DynamoDB store ${front.endpoint}, table ${TABLE}: DescribeTable failed`);
      expect(error.message).toMatch(/self-signed certificate|unable to verify/);
      // Nothing was sent to a server that was not verified
      expect(front.requests).toHaveLength(0);
    });

    it("in a TEE refuses a plaintext endpoint and works over TLS", async () => {
      await prepare();
      const platform = untrustedPlatform();
      await expect(open({endpoint: `http://127.0.0.1:${front.port}`, ca: undefined}, {platform})).rejects.toThrow(
        "Store type dynamodb needs an https endpoint with --tee nitro"
      );
      const stores = await open({}, {platform});
      await stores.init(ROOT);
    });

    it("on a trusted host allows plaintext to a loopback address only, with a warning", async () => {
      const plain = await startDynamoDbFront({backend: memory.backend, credentials: TEST_CREDENTIALS, plaintext: true});
      fronts.push(plain);
      await prepare();
      const platform = recordingPlatform();
      const stores = await open({endpoint: plain.endpoint, ca: undefined}, {platform});
      await stores.init(ROOT);
      expect(platform.dialed).toEqual([`127.0.0.1:${plain.port}`]);
      expect(plain.connections).toBe(1);
      expect(log.text()).toContain("DynamoDB store connection is not encrypted");

      const remote = {endpoint: "http://dynamodb.example.org:8000", ca: undefined};
      await expect(open(remote)).rejects.toThrow("The dynamodb store endpoint has no TLS");
      // Nothing connects before `init`
      await open(remote, {dangerouslyInsecure: true});
    });

    it("closes its connections on release, and release can be called twice", async () => {
      await prepare();
      const stores = await open();
      await stores.init(ROOT);
      expect(front.openConnections()).toBeGreaterThan(0);
      await stores.release();
      await stores.release();
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));
      // And opens no new one for a request that comes late
      await expect(stores.slashing.get(META_KEY)).rejects.toThrow("The DynamoDB store is closed");
      expect(front.openConnections()).toBe(0);
    });
  });

  describe("boot checks", () => {
    it("pass on prepared tables with four requests and change nothing", async () => {
      await prepare();
      const before = JSON.stringify(Array.from(memory.tables.get(TABLE)?.items.entries() ?? []));
      const stores = await open();
      await stores.init(ROOT);
      expect(front.requests.map((r) => `${r.operation} ${r.status}`)).toEqual([
        "DescribeTable 200",
        "GetItem 200",
        // The write that proves the permission and loses its condition
        "PutItem 400",
        "Query 200",
      ]);
      expect(JSON.stringify(Array.from(memory.tables.get(TABLE)?.items.entries() ?? []))).toBe(before);
      expect(log.text()).not.toContain("warn");
    });

    it("describe both tables when the history has its own", async () => {
      await prepare();
      memory.createTable("signer-history");
      const stores = await open({historyTable: "signer-history"});
      await stores.init(ROOT);
      expect(front.requests.map((r) => `${r.operation} ${r.table}`)).toEqual([
        `DescribeTable ${TABLE}`,
        "DescribeTable signer-history",
        `GetItem ${TABLE}`,
        `PutItem ${TABLE}`,
        "Query signer-history",
      ]);
      const missing = await initFailure({historyTable: "no-such-history"});
      expect(missing.message).toContain("DynamoDB table no-such-history does not exist");
    });

    it("refuse a table that does not exist, and create nothing", async () => {
      const error = await initFailure();
      expect(error.message).toContain(`DynamoDB table ${TABLE} does not exist in eu-west-1 at ${front.endpoint}`);
      expect(error.message).toContain("remote-signer dynamodb table-json");
      expect(memory.tables.size).toBe(0);
      expect(front.requests.map((r) => r.operation)).toEqual(["DescribeTable"]);
    });

    it("refuse a table with another key schema", async () => {
      const table = memory.createTable(TABLE);
      table.description.KeySchema = [{AttributeName: "id", KeyType: "HASH"}];
      table.description.AttributeDefinitions = [{AttributeName: "id", AttributeType: "S"}];
      expect((await initFailure()).message).toContain(
        `DynamoDB table ${TABLE} has the key schema id (HASH, S); the store needs pk (HASH, S) + sk (RANGE, S)`
      );

      // The right names with a number where the store writes a string
      table.description.KeySchema = DYNAMODB_TABLE_SCHEMA.KeySchema;
      table.description.AttributeDefinitions = [
        {AttributeName: "pk", AttributeType: "S"},
        {AttributeName: "sk", AttributeType: "N"},
      ];
      expect((await initFailure()).message).toContain("pk (HASH, S) + sk (RANGE, N)");
    });

    it("refuse a table that is not ready, and a global table", async () => {
      await prepare();
      const table = memory.tables.get(TABLE);
      if (table === undefined) throw new Error("no table");
      table.description.TableStatus = "CREATING";
      expect((await initFailure()).message).toContain(`DynamoDB table ${TABLE} is CREATING`);

      table.description.TableStatus = "ACTIVE";
      table.description.Replicas = [{RegionName: "us-east-1"}];
      expect((await initFailure()).message).toContain(
        `DynamoDB table ${TABLE} is a global table (replicas in us-east-1, consistency EVENTUAL)`
      );
      table.description.MultiRegionConsistency = "STRONG";
      expect((await initFailure()).message).toContain("consistency STRONG");
    });

    it("refuse a table without a network binding, and do not create one", async () => {
      memory.createTable(TABLE);
      const error = await initFailure();
      expect(error.message).toContain(`DynamoDB table ${TABLE} has no meta record for a network`);
      expect(error.message).toContain("dynamodb meta-json");
      expect(memory.tables.get(TABLE)?.items.size).toBe(0);
      expect(front.requests.map((r) => r.operation)).toEqual(["DescribeTable", "GetItem"]);
    });

    it("refuse credentials the endpoint does not accept, without printing a secret", async () => {
      await prepare();
      const wrongSecret = "not-the/Secret+Access/Key0123456789abcde";
      const cases: [Partial<DynamoDbStorePayload["credentials"]>, string][] = [
        [{accessKeyId: "AKIAUNKNOWNKEY000000"}, "access key ...0000 (UnrecognizedClientException"],
        [{secretAccessKey: wrongSecret}, "access key ...ORE0 (InvalidSignatureException"],
        [{sessionToken: "an-unexpected-session-token"}, "(UnrecognizedClientException"],
      ];
      for (const [credentials, expected] of cases) {
        const error = await initFailure({credentials: {...TEST_CREDENTIALS, ...credentials}});
        expect(error.message).toContain("DynamoDB refused the store's");
        expect(error.message).toContain(expected);
        expect(error.message).toContain("Check store.credentials in the bundle");
        for (const text of [error.message, error.stack ?? "", String((error.cause as Error).stack), log.text()]) {
          expect(text).not.toContain(wrongSecret);
          expect(text).not.toContain(TEST_CREDENTIALS.secretAccessKey);
          expect(text).not.toContain("an-unexpected-session-token");
        }
      }
    });

    it("say so when temporary credentials have expired, and warn that they will", async () => {
      const sessionToken = "a-session-token-of-temporary-credentials";
      const temporary = await startDynamoDbFront({
        backend: memory.backend,
        credentials: {...TEST_CREDENTIALS, sessionToken},
      });
      fronts.push(temporary);
      await prepare();
      const store = frontStore(temporary, {credentials: {...TEST_CREDENTIALS, sessionToken}});
      const stores = await createStores(store, {
        platform: new NonePlatform(),
        dangerouslyInsecure: false,
        logger: log.logger,
      });
      opened.push(stores);
      await stores.init(ROOT);
      expect(log.text()).toContain("DynamoDB store uses temporary credentials");

      temporary.tokenExpired = true;
      await expect(stores.init(ROOT)).rejects.toThrow("its temporary credentials have expired. Build a new bundle");
      expect(log.text()).not.toContain(sessionToken);
    });

    it("name the action a policy is missing", async () => {
      await prepare();
      for (const action of ["DescribeTable", "GetItem", "PutItem", "Query"]) {
        front.deny = new Set([`dynamodb:${action}`]);
        const error = await initFailure();
        expect(error.message).toContain(
          `The store's access key ...ORE0 is not allowed dynamodb:${action} on table ${TABLE}`
        );
        expect(error.message).toContain("remote-signer dynamodb policy-json");
      }
      // A read-only key: found at start, not at the first signature
      expect(memory.tables.get(TABLE)?.items.size).toBe(1);
    });

    it("report an endpoint that cannot be reached, and one that answers with an error", async () => {
      await prepare();
      front.block();
      const unreachable = await initFailure();
      expect(unreachable.message).toContain(`DynamoDB store ${front.endpoint}, table ${TABLE}: DescribeTable failed`);

      front.unblock();
      front.intercept = () => awsError(400, "ValidationException", "One or more parameter values were invalid");
      expect((await initFailure()).message).toContain(
        "DescribeTable failed: ValidationException: One or more parameter values were invalid"
      );
    });

    it("warn about a table that one call can delete", async () => {
      await prepare();
      const table = memory.tables.get(TABLE);
      if (table === undefined) throw new Error("no table");
      table.description.DeletionProtectionEnabled = false;
      const stores = await open();
      await stores.init(ROOT);
      expect(log.text()).toContain("DynamoDB table has no deletion protection");
    });
  });

  describe("SignerNode", () => {
    const SIGNING_TOKEN = "s".repeat(43);
    let tls: ReturnType<typeof makeTlsFixture>;
    const nodes: SignerNode[] = [];

    beforeAll(() => {
      tls = makeTlsFixture();
    });

    afterAll(() => fs.rmSync(tls.dir, {recursive: true, force: true}));

    afterEach(async () => {
      await Promise.all(nodes.splice(0).map((node) => node.close()));
    });

    /** A signer as it runs in a TEE: untrusted host, TLS and tokens, time from a quorum */
    async function startInTee(store: DynamoDbStorePayload, root = GVR_HEX): Promise<SignerNode> {
      const config = testSignerConfig({
        store,
        api: {tls: {cert: tls.cert, key: tls.key}, auth: {signing: [hashToken(SIGNING_TOKEN)]}},
      });
      config.network.genesisValidatorsRoot = root;
      const node = await SignerNode.init({
        launch: testLaunchConfig({tee: "nitro"}),
        config,
        logger: log.logger,
        platform: untrustedPlatform(),
        clock: {createTimeSource: fakeTimeSources().create},
      });
      nodes.push(node);
      return node;
    }

    function sign(node: SignerNode, message: TestMessage): Promise<TestResponse> {
      return request(`https://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkeys[0]}`, {
        body: message.body,
        ca: tls.cert,
        headers: {authorization: `Bearer ${SIGNING_TOKEN}`},
      });
    }

    it("in a TEE boots on the store, signs, keeps protection across a restart, and closes its connections", async () => {
      await prepare();
      const store = frontStore(front);
      const first = await startInTee(store);
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const signed = await sign(first, attestation);
      expect(signed.status, signed.text).toBe(200);
      expect(verifySignature(pubkeys[0], attestation, signed.json.signature)).toBe(true);
      expect((await sign(first, blockMessage(CURRENT_SLOT))).status).toBe(200);
      expect(log.text()).toContain(`"store":"dynamodb","storeEndpoint":"${front.endpoint}","storeTable":"${TABLE}"`);

      await first.close();
      nodes.splice(0);
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));
      // History is flushed at shutdown, into the same table
      const partitionKeys = Array.from(memory.tables.get(TABLE)?.items.values() ?? []).map((item) => item.pk.S);
      expect(partitionKeys).toContain(HISTORY_PARTITION_KEY);

      // A new signer knows only what the table holds
      const second = await startInTee(store);
      expect((await sign(second, attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc))).status).toBe(412);
      expect((await sign(second, blockMessage(CURRENT_SLOT, 0xcc))).status).toBe(412);
      const again = await sign(second, attestation);
      expect(again.json.signature).toBe(signed.json.signature);
      expect(log.text()).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    });

    it("refuses a store of another network, and a boot that fails leaves no connection open", async () => {
      await prepare();
      await expect(startInTee(frontStore(front), `0x${"43".repeat(32)}`)).rejects.toThrow(
        "different genesisValidatorsRoot"
      );
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));

      memory.tables.delete(TABLE);
      await expect(startInTee(frontStore(front))).rejects.toThrow(`DynamoDB table ${TABLE} does not exist`);
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));
    });

    it("fails a message while the endpoint is away and signs again when it is back", async () => {
      await prepare();
      const node = await startInTee(frontStore(front));
      expect((await sign(node, attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2))).status).toBe(200);

      front.block();
      const lost = attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1);
      const failed = await sign(node, lost);
      expect(failed.status, failed.text).toBe(500);
      expect(failed.json?.signature).toBeUndefined();

      front.unblock();
      const retried = await sign(node, lost);
      expect(retried.status, retried.text).toBe(200);
      expect(verifySignature(pubkeys[0], lost, retried.json.signature)).toBe(true);
    }, 30_000);
  });
});
