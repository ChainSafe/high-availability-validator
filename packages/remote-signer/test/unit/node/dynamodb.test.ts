import fs from "node:fs";
import {DynamoDBClient} from "@aws-sdk/client-dynamodb";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {META_KEY, initSlashingStore} from "@lodestar/signer";
import {DYNAMODB_TABLE_SCHEMA} from "@lodestar/signer/slashingStore/stores/dynamodb";
import {fromHex} from "@lodestar/utils";
import {hashToken} from "../../../src/api/auth.js";
import {DynamoDbStorePayload} from "../../../src/bundle/types.js";
import {
  HISTORY_PARTITION_KEY,
  HISTORY_PROBE_SORT_KEY,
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
  MemoryTable,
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

/**
 * Every path read through `fs/promises`, which is how the AWS SDK reads its configuration files.
 * Set up before the imports above run: the SDK takes its own reference to `readFile` when it loads.
 */
const filesRead = vi.hoisted(() => {
  const promises = process.getBuiltinModule("node:fs/promises");
  const paths: string[] = [];
  const readFile = promises.readFile;
  promises.readFile = ((...args: Parameters<typeof readFile>) => {
    paths.push(String(args[0]));
    return readFile(...args);
  }) as typeof readFile;
  return paths;
});

/** The names `frontStore` puts in a bundle */
const SLASHING = "signer-slashing";
const HISTORY = "signer-history";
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

  /** The two tables as the administrator's commands leave them */
  async function prepare(root = ROOT): Promise<void> {
    memory.createTable(SLASHING);
    memory.createTable(HISTORY);
    memory.put(SLASHING, (await dynamoDbMetaItem(SLASHING, root)).Item as Item);
  }

  function table(name: string): MemoryTable {
    const found = memory.tables.get(name);
    if (found === undefined) throw new Error(`no table ${name}`);
    return found;
  }

  async function open(
    store: Partial<DynamoDbStorePayload> = {},
    opts: {
      platform?: Pick<TeePlatform, "name" | "hostTrusted" | "dial">;
      dangerouslyInsecure?: boolean;
      pruneHistory?: boolean;
      front?: DynamoDbFront;
    } = {}
  ): Promise<Stores> {
    const stores = await createStores(frontStore(opts.front ?? front, store), {
      platform: opts.platform ?? new NonePlatform(),
      dangerouslyInsecure: opts.dangerouslyInsecure ?? false,
      pruneHistory: opts.pruneHistory ?? false,
      logger: log.logger,
    });
    opened.push(stores);
    return stores;
  }

  async function initFailure(
    store: Partial<DynamoDbStorePayload> = {},
    opts: {pruneHistory?: boolean} = {}
  ): Promise<Error> {
    const stores = await open(store, opts);
    try {
      await stores.init(ROOT);
    } catch (e) {
      return e as Error;
    }
    throw new Error("Expected the store to refuse");
  }

  /** Everything both tables hold, to show that a check changed nothing */
  function snapshot(): string {
    return JSON.stringify([memory.items(SLASHING), memory.items(HISTORY)]);
  }

  describe("what the administrator's commands print", () => {
    it("a table definition for each of the two tables, with the store classes' key schema", () => {
      for (const [role, name] of [
        ["slashing", SLASHING],
        ["history", HISTORY],
      ] as const) {
        expect(dynamoDbTableDefinition(role, name)).toEqual({
          TableName: name,
          KeySchema: DYNAMODB_TABLE_SCHEMA.KeySchema,
          AttributeDefinitions: DYNAMODB_TABLE_SCHEMA.AttributeDefinitions,
          BillingMode: "PAY_PER_REQUEST",
          DeletionProtectionEnabled: true,
        });
      }
      expect(() => dynamoDbTableDefinition("slashing", "arn:aws:dynamodb:eu-west-1:111122223333:table/x")).toThrow(
        "table name"
      );
    });

    it("the meta item is the item the store class itself writes on a new table", async () => {
      memory.createTable(SLASHING);
      memory.createTable(HISTORY);
      const stores = await open();
      await initSlashingStore(stores.slashing, ROOT);
      const written = table(SLASHING).items.get(`${META_KEY}\u0000record`);
      const printed = await dynamoDbMetaItem(SLASHING, ROOT);
      expect(printed.Item).toEqual(written);
      expect(printed.ConditionExpression).toBe("attribute_not_exists(pk)");
      expect(printed.TableName).toBe(SLASHING);
    });

    it("the policy: records can be read and written, never deleted or listed; the history table takes the rest", () => {
      const options = {region: "eu-west-1", accountId: "111122223333", slashingTable: SLASHING, historyTable: HISTORY};
      expect(dynamoDbStorePolicy(options)).toEqual({
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "SignerSlashingRecords",
            Effect: "Allow",
            Action: ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
            Resource: `arn:aws:dynamodb:eu-west-1:111122223333:table/${SLASHING}`,
          },
          {
            Sid: "SignerHistory",
            Effect: "Allow",
            Action: ["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"],
            Resource: `arn:aws:dynamodb:eu-west-1:111122223333:table/${HISTORY}`,
          },
        ],
      });

      const noPruning = dynamoDbStorePolicy({...options, region: "us-gov-west-1", pruneHistory: false}) as {
        Statement: {Action: string[]; Resource: string}[];
      };
      expect(noPruning.Statement[1].Action).toEqual(["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query"]);
      expect(noPruning.Statement[1].Resource).toBe(
        `arn:aws-us-gov:dynamodb:us-gov-west-1:111122223333:table/${HISTORY}`
      );
    });

    it("the policy is refused for one table, and for an account ID that is not one", () => {
      const options = {region: "eu-west-1", accountId: "111122223333", slashingTable: SLASHING, historyTable: HISTORY};
      expect(() => dynamoDbStorePolicy({...options, historyTable: SLASHING})).toThrow("another table");
      expect(() => dynamoDbStorePolicy({...options, historyTable: SLASHING.toUpperCase()})).toThrow("another table");
      expect(() => dynamoDbStorePolicy({...options, accountId: "1234"})).toThrow("12 digits");
    });
  });

  describe("two tables", () => {
    it("records go to the slashing table and history to the history table, and nothing to the other", async () => {
      await prepare();
      const stores = await open();
      await stores.slashing.put("block/0xaa", new Uint8Array([1]), null);
      const name = await stores.history.append(7, "ab".repeat(8), new Uint8Array([2]));

      expect(
        memory
          .items(SLASHING)
          .map((item) => `${item.pk.S} ${item.sk.S}`)
          .sort()
      ).toEqual(["block/0xaa record", "meta record"]);
      // What the boot checks assume of the history class: one partition key, the segment name as sort key
      expect(memory.items(HISTORY).map((item) => `${item.pk.S} ${item.sk.S}`)).toEqual([
        `${HISTORY_PARTITION_KEY} ${name}`,
      ]);
      // The item the boot checks name is none a signer could write
      expect(name).not.toBe(HISTORY_PROBE_SORT_KEY);
      expect(HISTORY_PROBE_SORT_KEY.startsWith("history/")).toBe(true);
    });

    it("refuses one table under both names, whoever built the config", async () => {
      await prepare();
      await expect(open({historyTable: SLASHING})).rejects.toThrow("The dynamodb store needs two tables");
      await expect(open({historyTable: SLASHING.toUpperCase()})).rejects.toThrow("The dynamodb store needs two tables");
      expect(front.requests).toHaveLength(0);
    });

    it("refuses two names that DynamoDB describes as one table", async () => {
      await prepare();
      table(HISTORY).description.TableArn = table(SLASHING).description.TableArn;
      const error = await initFailure();
      expect(error.message).toContain(`DynamoDB tables ${SLASHING} and ${HISTORY} are one table`);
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

    it("the start-up log line names the endpoint and both tables, never the credentials", () => {
      expect(describeStore(frontStore(front))).toEqual({
        store: "dynamodb",
        storeEndpoint: front.endpoint,
        storeSlashingTable: SLASHING,
        storeHistoryTable: HISTORY,
      });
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
        "[default]\nregion = us-west-2\nendpoint_url = http://127.0.0.1:1\nretry_mode = adaptive\nmax_attempts = 1\n" +
          "aws_access_key_id = AKIAFROMTHEFILE00000\naws_secret_access_key = from-the-file\n" +
          "[profile hostile]\nregion = us-west-2\nendpoint_url = http://127.0.0.1:1\nretry_mode = adaptive\n" +
          "aws_access_key_id = AKIAFROMTHEFILE00000\naws_secret_access_key = from-the-file\n"
      );
      const environment = {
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
        AWS_RETRY_MODE: "adaptive",
        AWS_MAX_ATTEMPTS: "1",
        AWS_SDK_UA_APP_ID: "from-the-environment",
        AWS_AUTH_SCHEME_PREFERENCE: "sigv4a",
        AWS_PROFILE: "hostile",
        AWS_CONFIG_FILE: hostile,
        AWS_SHARED_CREDENTIALS_FILE: hostile,
        // The SDK looks for `.aws/config` under the home directory when the two above are unset
        HOME: hostileDir,
      };
      for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);

      try {
        const platform = recordingPlatform();
        const stores = await open({}, {platform, pruneHistory: true});
        await stores.init(ROOT);
        const version = await stores.slashing.put("block/0xaa", new Uint8Array([1]), null);
        expect(version).toBe("1");
        expect((await stores.slashing.get("block/0xaa")).record?.version).toBe("1");
        await stores.history.append(3, "cd".repeat(8), new Uint8Array([2]));

        // Each connection the endpoint accepted is one the platform dialled, to the bundle's endpoint
        expect(platform.dialed.length).toBeGreaterThan(0);
        expect(new Set(platform.dialed)).toEqual(new Set([`127.0.0.1:${front.port}`]));
        expect(front.connections).toBe(platform.dialed.length);
        // The front recomputed every signature with the bundle's secret: none was refused.
        // The three requests that fail are the boot checks that must lose their condition.
        expect(front.requests.length).toBeGreaterThan(9);
        expect(new Set(front.requests.map((r) => r.accessKeyId))).toEqual(new Set([TEST_CREDENTIALS.accessKeyId]));
        expect(front.requests.filter((r) => r.status !== 200).map((r) => r.operation)).toEqual([
          "PutItem",
          "PutItem",
          "DeleteItem",
        ]);
        // No AWS configuration file was opened, not even to be ignored
        expect(filesRead.filter((file) => file.startsWith(hostileDir) || file.includes(".aws"))).toEqual([]);

        // The same watch does see a client that leaves one setting to the SDK: the check above can fail
        vi.stubEnv("AWS_RETRY_MODE", undefined);
        const defaults = new DynamoDBClient({region: "eu-west-1", credentials: TEST_CREDENTIALS});
        expect(await (defaults.config.retryMode as () => Promise<string>)()).toBe("adaptive");
        defaults.destroy();
        expect(filesRead).toContain(hostile);
      } finally {
        fs.rmSync(hostileDir, {recursive: true, force: true});
      }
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
      expect(error.message).toContain(`DynamoDB store ${front.endpoint}, table ${SLASHING}: DescribeTable failed`);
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
    it("pass on prepared tables and change nothing", async () => {
      await prepare();
      const before = snapshot();
      const stores = await open();
      await stores.init(ROOT);
      expect(front.requests.map((r) => `${r.operation} ${r.table} ${r.status}`)).toEqual([
        `DescribeTable ${SLASHING} 200`,
        `DescribeTable ${HISTORY} 200`,
        `GetItem ${SLASHING} 200`,
        // The writes that prove a permission and lose their condition
        `PutItem ${SLASHING} 400`,
        `Query ${HISTORY} 200`,
        `PutItem ${HISTORY} 400`,
      ]);
      expect(snapshot()).toBe(before);
      expect(log.text()).not.toContain("warn");
    });

    it("also check the permission to delete history when the signer will prune it", async () => {
      await prepare();
      const before = snapshot();
      const stores = await open({}, {pruneHistory: true});
      await stores.init(ROOT);
      expect(front.requests.slice(-2).map((r) => `${r.operation} ${r.table} ${r.status}`)).toEqual([
        `PutItem ${HISTORY} 400`,
        `DeleteItem ${HISTORY} 400`,
      ]);
      expect(snapshot()).toBe(before);

      // A key without it starts a signer that does not prune, and stops one that does
      front.deny = new Set(["dynamodb:DeleteItem"]);
      await (await open()).init(ROOT);
      const error = await initFailure({}, {pruneHistory: true});
      expect(error.message).toContain(`is not allowed dynamodb:DeleteItem on table ${HISTORY}`);
    });

    it("change nothing even when history is there, and write no item of their own", async () => {
      await prepare();
      const stores = await open({}, {pruneHistory: true});
      await stores.history.append(7, "ab".repeat(8), new Uint8Array([1]));
      const before = snapshot();
      await stores.init(ROOT);
      await stores.init(ROOT);
      expect(snapshot()).toBe(before);
      expect(memory.items(HISTORY).map((item) => item.sk.S)).not.toContain(HISTORY_PROBE_SORT_KEY);
    });

    it("refuse a table that does not exist, and create nothing", async () => {
      const none = await initFailure();
      expect(none.message).toContain(`DynamoDB table ${SLASHING} does not exist in eu-west-1 at ${front.endpoint}`);
      expect(none.message).toContain("remote-signer dynamodb table-json");
      expect(memory.tables.size).toBe(0);
      expect(front.requests.map((r) => r.operation)).toEqual(["DescribeTable"]);

      // The history table is as necessary as the other
      memory.createTable(SLASHING);
      const noHistory = await initFailure();
      expect(noHistory.message).toContain(`DynamoDB table ${HISTORY} does not exist`);
      expect(Array.from(memory.tables.keys())).toEqual([SLASHING]);
    });

    it("refuse a table with another key schema, whichever of the two it is", async () => {
      await prepare();
      for (const name of [SLASHING, HISTORY]) {
        const description = table(name).description;
        const good = {KeySchema: description.KeySchema, AttributeDefinitions: description.AttributeDefinitions};
        description.KeySchema = [{AttributeName: "id", KeyType: "HASH"}];
        description.AttributeDefinitions = [{AttributeName: "id", AttributeType: "S"}];
        expect((await initFailure()).message).toContain(
          `DynamoDB table ${name} has the key schema id (HASH, S); the store needs pk (HASH, S) + sk (RANGE, S)`
        );

        // The right names with a number where the store writes a string
        description.KeySchema = good.KeySchema;
        description.AttributeDefinitions = [
          {AttributeName: "pk", AttributeType: "S"},
          {AttributeName: "sk", AttributeType: "N"},
        ];
        expect((await initFailure()).message).toContain("pk (HASH, S) + sk (RANGE, N)");
        Object.assign(description, good);
      }
    });

    it("refuse a table that is not ready, and a global table", async () => {
      await prepare();
      const description = table(SLASHING).description;
      description.TableStatus = "CREATING";
      expect((await initFailure()).message).toContain(`DynamoDB table ${SLASHING} is CREATING`);

      description.TableStatus = "ACTIVE";
      description.Replicas = [{RegionName: "us-east-1"}];
      expect((await initFailure()).message).toContain(
        `DynamoDB table ${SLASHING} is a global table (replicas in us-east-1, consistency EVENTUAL)`
      );
      description.MultiRegionConsistency = "STRONG";
      expect((await initFailure()).message).toContain("consistency STRONG");
    });

    it("refuse a slashing table without a network binding, and do not create one", async () => {
      memory.createTable(SLASHING);
      memory.createTable(HISTORY);
      const error = await initFailure();
      expect(error.message).toContain(`DynamoDB table ${SLASHING} has no meta record for a network`);
      expect(error.message).toContain("dynamodb meta-json");
      expect(memory.items(SLASHING)).toEqual([]);
      expect(front.requests.map((r) => r.operation)).toEqual(["DescribeTable", "DescribeTable", "GetItem"]);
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
      const credentials = {...TEST_CREDENTIALS, sessionToken};
      const temporary = await startDynamoDbFront({backend: memory.backend, credentials});
      fronts.push(temporary);
      await prepare();
      const stores = await open({credentials}, {front: temporary});
      await stores.init(ROOT);
      expect(log.text()).toContain("DynamoDB store uses temporary credentials");

      temporary.tokenExpired = true;
      await expect(stores.init(ROOT)).rejects.toThrow("its temporary credentials have expired. Build a new bundle");
      expect(log.text()).not.toContain(sessionToken);
    });

    it("name the action a policy is missing, and the table it is missing on", async () => {
      await prepare();
      const before = snapshot();
      for (const [action, name] of [
        ["DescribeTable", SLASHING],
        ["GetItem", SLASHING],
        ["PutItem", SLASHING],
        ["Query", HISTORY],
      ]) {
        front.deny = new Set([`dynamodb:${action}`]);
        const error = await initFailure();
        expect(error.message).toContain(
          `The store's access key ...ORE0 is not allowed dynamodb:${action} on table ${name}`
        );
        expect(error.message).toContain("remote-signer dynamodb policy-json");
      }

      // A key that may write records but not history: found at start, not at the first lost segment
      front.deny = new Set();
      front.intercept = (operation, body) =>
        operation === "PutItem" && body.includes(`"${HISTORY}"`)
          ? awsError(400, "AccessDeniedException", "User is not authorized to perform: dynamodb:PutItem")
          : undefined;
      expect((await initFailure()).message).toContain(`is not allowed dynamodb:PutItem on table ${HISTORY}`);
      expect(snapshot()).toBe(before);
    });

    it("report an endpoint that cannot be reached, and one that answers with an error", async () => {
      await prepare();
      front.block();
      const unreachable = await initFailure();
      expect(unreachable.message).toContain(
        `DynamoDB store ${front.endpoint}, table ${SLASHING}: DescribeTable failed`
      );

      front.unblock();
      front.intercept = () => awsError(400, "ValidationException", "One or more parameter values were invalid");
      expect((await initFailure()).message).toContain(
        "DescribeTable failed: ValidationException: One or more parameter values were invalid"
      );
    });

    it("warn about a table that one call can delete", async () => {
      await prepare();
      table(HISTORY).description.DeletionProtectionEnabled = false;
      const stores = await open();
      await stores.init(ROOT);
      expect(log.text()).toContain("DynamoDB table has no deletion protection");
      expect(log.text()).toContain(`"table":"${HISTORY}"`);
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
    async function startInTee(store: DynamoDbStorePayload, root = GVR_HEX, retentionDays = 0): Promise<SignerNode> {
      const config = testSignerConfig({
        store,
        api: {tls: {cert: tls.cert, key: tls.key}, auth: {signing: [hashToken(SIGNING_TOKEN)]}},
      });
      config.network.genesisValidatorsRoot = root;
      const node = await SignerNode.init({
        launch: testLaunchConfig({tee: "nitro", history: {enabled: true, retentionDays}}),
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
      expect(log.text()).toContain(
        `"store":"dynamodb","storeEndpoint":"${front.endpoint}","storeSlashingTable":"${SLASHING}","storeHistoryTable":"${HISTORY}"`
      );

      await first.close();
      nodes.splice(0);
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));
      // History is flushed at shutdown, into its own table; the records are in theirs
      expect(memory.items(HISTORY).length).toBeGreaterThan(0);
      expect(memory.items(HISTORY).every((item) => item.pk.S === HISTORY_PARTITION_KEY)).toBe(true);
      expect(
        memory
          .items(SLASHING)
          .map((item) => item.pk.S)
          .sort()
      ).toEqual([`attestation/${pubkeys[0]}`, `block/${pubkeys[0]}`, "meta"]);

      // A new signer knows only what the table holds
      const second = await startInTee(store);
      expect((await sign(second, attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc))).status).toBe(412);
      expect((await sign(second, blockMessage(CURRENT_SLOT, 0xcc))).status).toBe(412);
      const again = await sign(second, attestation);
      expect(again.json.signature).toBe(signed.json.signature);
      expect(log.text()).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    });

    it("checks the permission to delete history only when started with a history retention", async () => {
      await prepare();
      front.deny = new Set(["dynamodb:DeleteItem"]);
      await startInTee(frontStore(front));
      await expect(startInTee(frontStore(front), GVR_HEX, 30)).rejects.toThrow(
        `is not allowed dynamodb:DeleteItem on table ${HISTORY}`
      );
    });

    it("refuses a store of another network, and a boot that fails leaves no connection open", async () => {
      await prepare();
      await expect(startInTee(frontStore(front), `0x${"43".repeat(32)}`)).rejects.toThrow(
        "different genesisValidatorsRoot"
      );
      await vi.waitFor(() => expect(front.openConnections()).toBe(0));

      memory.tables.delete(HISTORY);
      await expect(startInTee(frontStore(front))).rejects.toThrow(`DynamoDB table ${HISTORY} does not exist`);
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
