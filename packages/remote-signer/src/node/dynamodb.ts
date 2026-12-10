import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  DescribeTableCommand,
  DynamoDBClient,
  PutItemCommand,
  TableDescription,
} from "@aws-sdk/client-dynamodb";
import {NodeHttpHandler} from "@smithy/node-http-handler";
import {HISTORY_PREFIX, META_KEY} from "@lodestar/signer";
import {DynamoDbHistoryStore} from "@lodestar/signer/historyStore/stores/dynamodb";
import {DYNAMODB_TABLE_SCHEMA, DynamoDbSlashingStore} from "@lodestar/signer/slashingStore/stores/dynamodb";
import {Logger} from "@lodestar/utils";
import {DynamoDbStorePayload} from "../bundle/types.js";
import {TeePlatform} from "../platform/interface.js";
import {isLoopback} from "../platform/serve.js";
import {createHttpAgent, createHttpsAgent} from "../platform/transport.js";
import {DynamoDbEndpoint, resolveDynamoDbEndpoint} from "./dynamodbEndpoint.js";
import type {Stores} from "./stores.js";

// The `dynamodb` store of 03 in the application: one AWS client whose connections are opened
// with `platform.dial`, so inside a TEE every byte crosses the forwarder as untrusted transport
// and TLS ends in the signer. Behaviour of the AWS SDK relied on here was read from
// `@aws-sdk/client-dynamodb` 3.1169.0, `@smithy/core` 3.40.0 and `@smithy/node-http-handler` 4.14.2.

/** Time allowed for the platform to open a connection */
const CONNECT_TIMEOUT_MS = 3000;
/** A request that has no answer after this long is abandoned and its connection closed */
const REQUEST_TIMEOUT_MS = 5000;
/** Attempts per request, the first one included. Repeating a conditional write is safe: see `createDynamoDbStores`. */
const MAX_ATTEMPTS = 3;
/** Connections kept to the endpoint: the number the AWS SDK uses for its own agents */
const MAX_SOCKETS = 50;

/** Partition key shared by all signing history items */
export const HISTORY_PARTITION_KEY = "history";
/**
 * Sort key of the history item the boot checks name and never write. No segment has this name:
 * a segment name continues with an epoch number.
 */
export const HISTORY_PROBE_SORT_KEY = `${HISTORY_PREFIX}boot-check`;

export interface DynamoDbStoresOptions {
  store: DynamoDbStorePayload;
  /** Every connection of the store is opened with this platform's `dial` (05) */
  platform: Pick<TeePlatform, "name" | "hostTrusted" | "dial">;
  dangerouslyInsecure: boolean;
  /** The signer will delete old signing history: check at boot that it may */
  pruneHistory: boolean;
  logger: Logger;
}

/**
 * Boot step 3 (06) for `store.type = dynamodb`. Nothing connects until `init`.
 *
 * Slashing records and signing history live in two tables, never in one (03).
 *
 * `init` refuses tables an administrator has not prepared: the signer never creates a table or
 * the `meta` record itself, so pointing it at a wrong, empty or re-created table cannot start a
 * second signing history for keys that have signed before.
 *
 * The AWS client repeats a request that failed in transit. For the stores' conditional writes
 * that is safe: if the first attempt did reach DynamoDB, the repeat fails its condition, the
 * signer reads the record again and finds its own entry there (03 rule 1).
 */
export function createDynamoDbStores(opts: DynamoDbStoresOptions): Stores {
  const {store, platform, logger} = opts;
  const endpoint = resolveDynamoDbEndpoint(store);
  const {slashingTable, historyTable} = store;
  // The bundle validation refuses this already; the stores must not depend on who built the config
  if (slashingTable.toLowerCase() === historyTable.toLowerCase()) {
    throw new Error("The dynamodb store needs two tables: store.historyTable must not be store.slashingTable");
  }

  if (!endpoint.tls) {
    // 06 "DynamoDB store": off a trusted host, the path to the endpoint is hostile
    if (!platform.hostTrusted) {
      throw new Error(`Store type dynamodb needs an https endpoint with --tee ${platform.name}`);
    }
    if (!isLoopback(endpoint.host) && !opts.dangerouslyInsecure) {
      throw new Error(
        "The dynamodb store endpoint has no TLS: use https, a loopback address, or pass --dangerously-insecure"
      );
    }
    logger.warn("DynamoDB store connection is not encrypted and the server is not verified", {
      endpoint: endpoint.url,
    });
  }
  if (store.credentials.sessionToken !== undefined) {
    logger.warn("DynamoDB store uses temporary credentials: signing stops when they expire, until a new bundle");
  }

  // The store talks to one server. Whatever the AWS client might otherwise decide to contact
  // (another Region, an address a response suggests), the connection is not opened.
  let released = false;
  const dialEndpointOnly: Pick<TeePlatform, "dial"> = {
    dial: (host, port) => {
      // A destroyed agent would still open a new connection for a late request
      if (released) return Promise.reject(new Error("The DynamoDB store is closed"));
      if (host !== endpoint.host || port !== endpoint.port) {
        return Promise.reject(new Error("The DynamoDB store connects to its configured endpoint only"));
      }
      return platform.dial(host, port);
    },
  };
  const httpsAgent = createHttpsAgent(dialEndpointOnly, {ca: store.ca});
  const httpAgent = createHttpAgent(dialEndpointOnly);
  httpsAgent.maxSockets = MAX_SOCKETS;
  httpAgent.maxSockets = MAX_SOCKETS;

  // Every setting the AWS client would otherwise look up in environment variables or in the
  // shared AWS configuration files is given here: the bundle alone describes the store.
  const client = new DynamoDBClient({
    region: store.region,
    endpoint: endpoint.url,
    // An object, not a provider: the client never falls back to its default credential chain,
    // which would ask the instance metadata service outside `platform.dial` (N-doc section 2)
    credentials: {...store.credentials},
    requestHandler: new NodeHttpHandler({
      httpsAgent,
      httpAgent,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    }),
    maxAttempts: MAX_ATTEMPTS,
    retryMode: "standard",
    defaultsMode: "standard",
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    // Both would let the client pick a host other than the endpoint
    endpointDiscoveryEnabled: false,
    accountIdEndpointMode: "disabled",
    authSchemePreference: ["sigv4"],
    userAgentAppId: "remote-signer",
    // Read when a request is signed, not when the client is built. False keeps the SDK's
    // correction of its clock from the `Date` header of the responses.
    disableClockSkewCorrection: false,
  });

  const slashing = new DynamoDbSlashingStore({client, tableName: slashingTable});
  const history = new DynamoDbHistoryStore({client, tableName: historyTable});
  const context: ErrorContext = {store, endpoint};

  return {
    slashing,
    history,
    // 03: compare-and-swap is the guarantee across signers; a networked store has no owner
    acquire: async () => {},
    init: async (_genesisValidatorsRoot) => {
      logger.info("DynamoDB store", {
        endpoint: endpoint.url,
        region: store.region,
        slashingTable,
        historyTable,
        accessKey: maskAccessKeyId(store.credentials.accessKeyId),
      });
      await assertInitialised({
        client,
        slashing,
        history,
        slashingTable,
        historyTable,
        pruneHistory: opts.pruneHistory,
        context,
        logger,
      });
      // `Signer.init` checks that `meta` is for this network
    },
    release: async () => {
      if (released) return;
      released = true;
      // Closes the connections that are open; a request still in flight fails
      client.destroy();
      // The handler only knows the agents once it has sent a request
      httpsAgent.destroy();
      httpAgent.destroy();
    },
  };
}

interface InitCheck {
  client: DynamoDBClient;
  slashing: DynamoDbSlashingStore;
  history: DynamoDbHistoryStore;
  slashingTable: string;
  historyTable: string;
  pruneHistory: boolean;
  context: ErrorContext;
  logger: Logger;
}

/**
 * Boot checks (06 "DynamoDB store"). Each one makes a request of the kind the signer will make
 * while signing, so a wrong table, key or policy stops the start instead of the first signature.
 * None of them changes the store.
 */
async function assertInitialised(check: InitCheck): Promise<void> {
  const {client, slashing, history, slashingTable, historyTable, context, logger} = check;

  const identities: string[] = [];
  for (const table of [slashingTable, historyTable]) {
    let description: TableDescription | undefined;
    try {
      description = (await client.send(new DescribeTableCommand({TableName: table}))).Table;
    } catch (e) {
      throw describeError(e, "DescribeTable", table, context);
    }
    assertTable(table, description, logger);
    identities.push(description?.TableArn ?? description?.TableId ?? table);
  }
  // Two names for one table would put records and history together after all
  if (identities[0] === identities[1]) {
    throw new Error(
      `DynamoDB tables ${slashingTable} and ${historyTable} are one table (${printable(identities[0])}): ` +
        "the store needs two"
    );
  }

  // The stores' own requests from here on: the wrappers of `Signer` are not in the way, so a
  // failure is a boot error with its own message
  let meta: Awaited<ReturnType<DynamoDbSlashingStore["get"]>>;
  try {
    meta = await slashing.get(META_KEY);
  } catch (e) {
    throw describeError(e, "GetItem", slashingTable, context);
  }
  if (meta.record === null) {
    throw new Error(`DynamoDB table ${slashingTable} has no meta record for a network. ${NOT_INITIALISED}`);
  }

  // Permission to write, proved without writing: a replacement of `meta` by its own bytes,
  // conditional on a version it does not have. DynamoDB authorises the request, then refuses
  // it for the condition. A key that may not write is refused for that instead.
  let written: string | null;
  try {
    written = await slashing.put(META_KEY, meta.record.value, (BigInt(meta.record.version) + 1n).toString());
  } catch (e) {
    throw describeError(e, "PutItem", slashingTable, context);
  }
  if (written !== null) {
    throw new Error(`DynamoDB table ${slashingTable}: the meta record changed while the store was checked`);
  }

  // The signing history is found and pruned with Query. Only the first page is asked for.
  try {
    for await (const _name of history.list()) break;
  } catch (e) {
    throw describeError(e, "Query", historyTable, context);
  }

  // Permission to append to the history and, where the signer will prune it, to delete from it.
  // The history class has no request that leaves the table as it is, so these two are made
  // here: on an item that is never written, with a condition that holds for no item at all.
  // The partition key of an item under the history's partition key cannot equal another value.
  const never = {
    ConditionExpression: "pk = :never",
    ExpressionAttributeValues: {":never": {S: "boot-check"}},
  };
  const probeKey = {pk: {S: HISTORY_PARTITION_KEY}, sk: {S: HISTORY_PROBE_SORT_KEY}};
  await expectConditionFailure(
    () => client.send(new PutItemCommand({TableName: historyTable, Item: probeKey, ...never})),
    "PutItem",
    historyTable,
    context
  );
  if (check.pruneHistory) {
    await expectConditionFailure(
      () => client.send(new DeleteItemCommand({TableName: historyTable, Key: probeKey, ...never})),
      "DeleteItem",
      historyTable,
      context
    );
  }
}

/** Run a conditional write that must lose its condition. Anything else is a boot error. */
async function expectConditionFailure(
  send: () => Promise<unknown>,
  operation: string,
  table: string,
  context: ErrorContext
): Promise<void> {
  try {
    await send();
  } catch (e) {
    if (e instanceof ConditionalCheckFailedException) return;
    throw describeError(e, operation, table, context);
  }
  throw new Error(`DynamoDB table ${table}: a ${operation} that must be refused was accepted`);
}

/** What `DescribeTable` must say of a table before the signer relies on it */
function assertTable(table: string, description: TableDescription | undefined, logger: Logger): void {
  if (description === undefined) throw new Error(`DynamoDB did not describe table ${table}`);

  // `UPDATING`: "The table/index remains available for data operations" (DynamoDB API, TableDescription)
  const status = description.TableStatus;
  if (status !== "ACTIVE" && status !== "UPDATING") {
    throw new Error(`DynamoDB table ${table} is ${printable(String(status))}: the store needs it ACTIVE`);
  }

  const keySchema = (description.KeySchema ?? []).map((key) => `${key.AttributeName} ${key.KeyType}`);
  const wantedSchema = DYNAMODB_TABLE_SCHEMA.KeySchema.map((key) => `${key.AttributeName} ${key.KeyType}`);
  const types = new Map((description.AttributeDefinitions ?? []).map((a) => [a.AttributeName, a.AttributeType]));
  const wrongType = DYNAMODB_TABLE_SCHEMA.AttributeDefinitions.some(
    (attribute) => types.get(attribute.AttributeName) !== attribute.AttributeType
  );
  if (keySchema.join(", ") !== wantedSchema.join(", ") || wrongType) {
    const found = (description.KeySchema ?? [])
      .map((key) => `${key.AttributeName} (${key.KeyType}, ${types.get(key.AttributeName)})`)
      .join(" + ");
    throw new Error(
      `DynamoDB table ${table} has the key schema ${printable(found)}; the store needs pk (HASH, S) + sk (RANGE, S). ` +
        "Provision the tables with the AWS Terraform DynamoDB module"
    );
  }

  // 03: no global tables. With eventual consistency between Regions a conditional write is
  // checked against the local copy only, so two signers in two Regions could both win one.
  const replicas = (description.Replicas ?? []).map((replica) => replica.RegionName ?? "?");
  if (replicas.length > 0) {
    const mode = description.MultiRegionConsistency ?? "EVENTUAL";
    throw new Error(
      `DynamoDB table ${table} is a global table (replicas in ${printable(replicas.join(", "))}, ` +
        `consistency ${printable(mode)}): the store needs a table of one Region`
    );
  }

  if (description.DeletionProtectionEnabled !== true) {
    logger.warn("DynamoDB table has no deletion protection: one DeleteTable call removes the records", {table});
  }
}

const NOT_INITIALISED =
  "An administrator provisions the tables with Terraform and initializes the network with `remote-signer dynamodb meta-json`. " +
  "The signer does not: a store that is missing must not become a new signing history for keys that have signed before";

interface ErrorContext {
  store: DynamoDbStorePayload;
  endpoint: DynamoDbEndpoint;
}

/**
 * Error names by which DynamoDB says it does not accept the access key or the signature made
 * with its secret. From the DynamoDB developer guide ("Error handling") and API reference
 * ("Common errors"), and `InvalidSignatureException` from the AWS SDK's own list of signature errors.
 */
const CREDENTIALS_REFUSED = [
  "UnrecognizedClientException",
  "InvalidSignatureException",
  "IncompleteSignatureException",
  "IncompleteSignature",
  "MissingAuthenticationTokenException",
];

/** One line that says what to fix, with nothing secret in it */
function describeError(e: unknown, operation: string, table: string, context: ErrorContext): Error {
  const {store, endpoint} = context;
  const error = e as Error & {code?: unknown};
  const name = printable(typeof error.name === "string" ? error.name : "Error");
  const code = typeof error.code === "string" ? ` (${printable(error.code)})` : "";
  const detail = redact(error.message ?? "", store);
  const accessKey = `access key ${maskAccessKeyId(store.credentials.accessKeyId)}`;
  const cause = {cause: redactedCause(error, store)};

  if (name === "ResourceNotFoundException") {
    return new Error(
      `DynamoDB table ${table} does not exist in ${store.region} at ${endpoint.url}. ${NOT_INITIALISED}`,
      cause
    );
  }
  if (CREDENTIALS_REFUSED.includes(name)) {
    return new Error(
      `DynamoDB refused the store's ${accessKey} (${name}: ${detail}). ` +
        "Check store.credentials in the bundle: the key is unknown, inactive, or its secret is wrong",
      cause
    );
  }
  if (name === "ExpiredTokenException") {
    return new Error(
      `DynamoDB refused the store's ${accessKey}: its temporary credentials have expired. Build a new bundle`,
      cause
    );
  }
  if (name === "AccessDeniedException") {
    return new Error(
      `The store's ${accessKey} is not allowed dynamodb:${operation} on table ${table} (${detail}). ` +
        "Check the dedicated store user policy in the AWS Terraform DynamoDB module",
      cause
    );
  }
  return new Error(
    `DynamoDB store ${endpoint.url}, table ${table}: ${operation} failed: ${name}: ${detail}${code}`,
    cause
  );
}

/** The original stack, for debug logs, with the same redaction */
function redactedCause(error: Error, store: DynamoDbStorePayload): Error {
  const cause = new Error(redact(error.message ?? "", store));
  cause.stack = redact(error.stack ?? "", store);
  return cause;
}

/** Neither the AWS SDK nor DynamoDB puts a secret in a message; this does not rely on it */
function redact(text: string, store: DynamoDbStorePayload): string {
  let out = text;
  for (const secret of [store.credentials.secretAccessKey, store.credentials.sessionToken]) {
    if (secret !== undefined) out = out.split(secret).join("[secret]");
  }
  return printable(out);
}

function printable(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, " ").slice(0, 500);
}

/** An access key ID is not a secret, but four characters are enough to tell two keys apart */
export function maskAccessKeyId(accessKeyId: string): string {
  return `...${accessKeyId.slice(-4)}`;
}
