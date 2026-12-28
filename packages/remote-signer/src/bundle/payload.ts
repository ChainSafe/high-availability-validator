import {networksChainConfig} from "@lodestar/config/networks";
import {isObject} from "./envelope.js";
import {
  ApiPayload,
  AuthPayload,
  BundlePayload,
  ClockPayload,
  DynamoDbStorePayload,
  KeyPayload,
  NetworkPayload,
  PqPayload,
  SignerConfig,
  StorePayload,
  TimeSourcePayload,
  TlsPayload,
  XmssRangePayload,
} from "./types.js";

// Payload validation and the multi-bundle merge (04). The payload is trusted only after
// decryption, but it is still operator input: every field is checked before use.

const ROOT_HEX = /^0x[0-9a-f]{64}$/;
const SECRET_KEY_HEX = /^0x[0-9a-fA-F]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const PAYLOAD_FIELDS = ["network", "store", "api", "clock", "pq", "keys", "interchange"];
const OPERATOR = /^[A-Za-z0-9._-]{1,64}$/;
const HOST = /^[A-Za-z0-9._:-]{1,253}$/;
/** `host:port`, or `*:port` for any host */
const NTP_SERVER = /^(\*|[A-Za-z0-9._:-]{1,253}):[1-9][0-9]{0,4}$/;
/** An AWS Region code, such as `eu-west-1`, `us-gov-west-1` or `eusc-de-east-1` */
const AWS_REGION = /^[a-z]{2,4}(-[a-z]{1,16}){1,3}-[0-9]{1,2}$/;
/** A DynamoDB table name, as its API defines it. An ARN does not match: it would choose its own endpoint. */
const DYNAMODB_TABLE = /^[A-Za-z0-9_.-]{3,255}$/;
/** An IAM access key ID: 16 to 128 word characters (IAM API model, `accessKeyIdType`) */
const AWS_ACCESS_KEY_ID = /^[A-Za-z0-9_]{16,128}$/;
/** Printable ASCII without spaces: what an HTTP header and a one-line file can carry unchanged */
const AWS_SECRET = /^[\x21-\x7e]{1,8192}$/;
/** `QuorumClock`: one faulty operator needs four that answer; it takes at most 16 */
const MIN_TIME_SOURCES = 4;
const MAX_TIME_SOURCES = 16;
const MAX_NTP_SERVERS = 16;

/** Decode and validate one decrypted payload. Error messages never include values. */
export function parsePayload(plaintext: Uint8Array): BundlePayload {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(plaintext));
  } catch {
    throw new Error("Bundle payload is not valid JSON");
  }
  return validatePayload(json);
}

export function validatePayload(json: unknown): BundlePayload {
  if (!isObject(json)) throw new Error("Bundle payload must be a JSON object");
  assertKnownFields(json, PAYLOAD_FIELDS, "payload");
  const payload: BundlePayload = {};
  if (json.network !== undefined) payload.network = validateNetwork(json.network);
  if (json.store !== undefined) payload.store = validateStore(json.store);
  if (json.api !== undefined) payload.api = validateApi(json.api);
  if (json.clock !== undefined) payload.clock = validateClock(json.clock);
  if (json.pq !== undefined) payload.pq = validatePq(json.pq);
  if (json.keys !== undefined) payload.keys = validateKeys(json.keys);
  if (json.interchange !== undefined && json.interchange !== null) {
    // Refuse rather than ignore: the operator expects these records to be imported
    throw new Error("Bundle payload interchange is not supported yet");
  }
  return payload;
}

function validateNetwork(value: unknown): NetworkPayload {
  if (!isObject(value)) throw new Error("Bundle payload network must be an object");
  assertKnownFields(value, ["genesisValidatorsRoot", "genesisTime", "chainConfig"], "network");
  const {genesisValidatorsRoot, genesisTime, chainConfig} = value;
  if (typeof genesisValidatorsRoot !== "string" || !ROOT_HEX.test(genesisValidatorsRoot)) {
    throw new Error("Bundle payload network.genesisValidatorsRoot must be 0x-prefixed lowercase hex of 32 bytes");
  }
  if (typeof genesisTime !== "number" || !Number.isSafeInteger(genesisTime) || genesisTime < 0) {
    throw new Error("Bundle payload network.genesisTime must be a non-negative integer");
  }
  if (typeof chainConfig === "string") {
    if (!Object.hasOwn(networksChainConfig, chainConfig)) {
      throw new Error(`Bundle payload network.chainConfig is not a known network: ${chainConfig}`);
    }
  } else if (!isObject(chainConfig)) {
    throw new Error("Bundle payload network.chainConfig must be a network name or a chain config object");
  }
  return {genesisValidatorsRoot, genesisTime, chainConfig};
}

function validateStore(value: unknown): StorePayload {
  if (!isObject(value) || typeof value.type !== "string") {
    throw new Error("Bundle payload store must be an object with a string type");
  }
  switch (value.type) {
    case "memory":
      assertKnownFields(value, ["type"], "store");
      return {type: "memory"};
    case "file":
      assertKnownFields(value, ["type", "dir"], "store");
      if (typeof value.dir !== "string" || value.dir === "") {
        throw new Error("Bundle payload store.dir must be a non-empty string");
      }
      return {type: "file", dir: value.dir};
    case "dynamodb":
      return validateDynamoDbStore(value);
    default:
      throw new Error(`Bundle payload store.type is not supported: ${value.type}`);
  }
}

function validateDynamoDbStore(value: Record<string, unknown>): DynamoDbStorePayload {
  assertKnownFields(
    value,
    ["type", "region", "slashingTable", "historyTable", "endpoint", "ca", "credentials"],
    "store"
  );
  const {region, slashingTable, historyTable, endpoint, ca, credentials} = value;
  if (typeof region !== "string" || !AWS_REGION.test(region)) {
    throw new Error("Bundle payload store.region must be an AWS Region code such as eu-west-1");
  }
  if (typeof slashingTable !== "string" || !DYNAMODB_TABLE.test(slashingTable)) {
    throw new Error("Bundle payload store.slashingTable must be a table name: 3 to 255 of A-Z a-z 0-9 _ . -");
  }
  if (typeof historyTable !== "string" || !DYNAMODB_TABLE.test(historyTable)) {
    throw new Error("Bundle payload store.historyTable must be a table name: 3 to 255 of A-Z a-z 0-9 _ . -");
  }
  // Slashing records and signing history are never kept in one table (03). Letter case is
  // ignored here: DynamoDB Local treats names that differ only in case as one table.
  if (historyTable.toLowerCase() === slashingTable.toLowerCase()) {
    throw new Error("Bundle payload store.historyTable must be another table than store.slashingTable");
  }
  if (!isObject(credentials)) throw new Error("Bundle payload store.credentials must be an object");
  assertKnownFields(credentials, ["accessKeyId", "secretAccessKey", "sessionToken"], "store.credentials");
  const {accessKeyId, secretAccessKey, sessionToken} = credentials;
  if (typeof accessKeyId !== "string" || !AWS_ACCESS_KEY_ID.test(accessKeyId)) {
    throw new Error("Bundle payload store.credentials.accessKeyId must be 16 to 128 letters, digits and _");
  }
  if (typeof secretAccessKey !== "string" || !AWS_SECRET.test(secretAccessKey)) {
    throw new Error("Bundle payload store.credentials.secretAccessKey must be printable ASCII without spaces");
  }
  const store: DynamoDbStorePayload = {
    type: "dynamodb",
    region,
    slashingTable,
    historyTable,
    credentials: {accessKeyId, secretAccessKey},
  };
  if (sessionToken !== undefined) {
    if (typeof sessionToken !== "string" || !AWS_SECRET.test(sessionToken)) {
      throw new Error("Bundle payload store.credentials.sessionToken must be printable ASCII without spaces");
    }
    store.credentials.sessionToken = sessionToken;
  }
  if (endpoint !== undefined) store.endpoint = validateEndpoint(endpoint);
  if (ca !== undefined) {
    if (typeof ca !== "string" || !ca.includes("-----BEGIN CERTIFICATE-----")) {
      throw new Error("Bundle payload store.ca must be PEM certificates");
    }
    // Without TLS nothing is checked against these roots: the operator would believe otherwise
    if (store.endpoint?.startsWith("http:")) {
      throw new Error("Bundle payload store.ca needs an https endpoint");
    }
    store.ca = ca;
  }
  return store;
}

/**
 * The endpoint names the server the signer connects to and whose certificate it checks, so it
 * is only a scheme, a host and an optional port. Returned in one normal form, so that two
 * bundles that mean the same endpoint agree.
 */
function validateEndpoint(value: unknown): string {
  const invalid = "Bundle payload store.endpoint must be https://host[:port] or http://host[:port]";
  if (typeof value !== "string" || value.length > 2048) throw new Error(invalid);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalid);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(invalid);
  // A user name, path, query or fragment has no meaning here and could hide the real host from a reader
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") throw new Error(invalid);
  if (url.pathname !== "/" || /[?#]/.test(value) || !/^https?:\/\/[^/]+\/?$/.test(value)) throw new Error(invalid);
  // An IPv6 address is written in brackets in a URL and without them everywhere else
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!HOST.test(host)) throw new Error(invalid);
  return url.origin;
}

function validateApi(value: unknown): ApiPayload {
  if (!isObject(value)) throw new Error("Bundle payload api must be an object");
  assertKnownFields(value, ["tls", "auth"], "api");
  const api: ApiPayload = {};
  if (value.tls !== undefined) api.tls = validateTls(value.tls);
  if (value.auth !== undefined) api.auth = validateAuth(value.auth);
  return api;
}

function validateTls(value: unknown): TlsPayload {
  if (!isObject(value)) throw new Error("Bundle payload api.tls must be an object");
  assertKnownFields(value, ["cert", "key"], "api.tls");
  const {cert, key} = value;
  if (typeof cert !== "string" || !cert.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error("Bundle payload api.tls.cert must be a PEM certificate chain");
  }
  if (typeof key !== "string" || !key.includes("-----BEGIN PRIVATE KEY-----")) {
    throw new Error("Bundle payload api.tls.key must be an unencrypted PKCS#8 PEM private key");
  }
  return {cert, key};
}

function validateAuth(value: unknown): AuthPayload {
  if (!isObject(value)) throw new Error("Bundle payload api.auth must be an object");
  assertKnownFields(value, ["signing", "admin"], "api.auth");
  const auth: AuthPayload = {};
  for (const role of ["signing", "admin"] as const) {
    const hashes = value[role];
    if (hashes === undefined) continue;
    if (!Array.isArray(hashes) || !hashes.every((h) => typeof h === "string" && SHA256_HEX.test(h))) {
      throw new Error(`Bundle payload api.auth.${role} must be an array of lowercase SHA-256 hex strings`);
    }
    auth[role] = hashes as string[];
  }
  return auth;
}

export function validateClock(value: unknown): ClockPayload {
  if (!isObject(value)) throw new Error("Bundle payload clock must be an object");
  assertKnownFields(value, ["sources"], "clock");
  const {sources} = value;
  if (!Array.isArray(sources) || sources.length < MIN_TIME_SOURCES || sources.length > MAX_TIME_SOURCES) {
    throw new Error(`Bundle payload clock.sources must be ${MIN_TIME_SOURCES} to ${MAX_TIME_SOURCES} time sources`);
  }
  const operators = new Set<string>();
  return {
    sources: sources.map((source: unknown, i): TimeSourcePayload => {
      const where = `clock.sources[${i}]`;
      if (!isObject(source)) throw new Error(`Bundle payload ${where} must be an object`);
      assertKnownFields(source, ["operator", "host", "port", "ntpServers", "ca"], where);
      const {operator, host, port, ntpServers, ca} = source;
      if (typeof operator !== "string" || !OPERATOR.test(operator)) {
        throw new Error(`Bundle payload ${where}.operator must be 1 to 64 of A-Z a-z 0-9 . _ -`);
      }
      // Two servers of one operator are one voice: the quorum counts operators
      if (operators.has(operator.toLowerCase())) {
        throw new Error(`Bundle payload ${where}.operator appears more than once: ${operator}`);
      }
      operators.add(operator.toLowerCase());
      if (typeof host !== "string" || !HOST.test(host))
        throw new Error(`Bundle payload ${where}.host is not a host name`);
      const out: TimeSourcePayload = {operator, host};
      if (port !== undefined) {
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(`Bundle payload ${where}.port must be 1 to 65535`);
        }
        out.port = port;
      }
      if (ntpServers !== undefined) {
        if (
          !Array.isArray(ntpServers) ||
          ntpServers.length === 0 ||
          ntpServers.length > MAX_NTP_SERVERS ||
          !ntpServers.every((server) => typeof server === "string" && NTP_SERVER.test(server))
        ) {
          throw new Error(`Bundle payload ${where}.ntpServers must be host:port or *:port entries`);
        }
        out.ntpServers = ntpServers as string[];
      }
      if (ca !== undefined) {
        if (typeof ca !== "string" || !ca.includes("-----BEGIN CERTIFICATE-----")) {
          throw new Error(`Bundle payload ${where}.ca must be PEM certificates`);
        }
        out.ca = ca;
      }
      return out;
    }),
  };
}

function validatePq(value: unknown): PqPayload {
  if (!isObject(value)) throw new Error("Bundle payload pq must be an object");
  assertKnownFields(value, ["initLeafRecords"], "pq");
  const out: PqPayload = {};
  if (value.initLeafRecords !== undefined) {
    if (typeof value.initLeafRecords !== "boolean") {
      throw new Error("Bundle payload pq.initLeafRecords must be a boolean");
    }
    out.initLeafRecords = value.initLeafRecords;
  }
  return out;
}

function validateXmssRange(value: unknown, where: string): XmssRangePayload {
  if (!isObject(value)) throw new Error(`Bundle payload ${where} must be an object`);
  assertKnownFields(value, ["first", "last"], where);
  const {first, last} = value;
  if (
    typeof first !== "number" ||
    typeof last !== "number" ||
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first < 0 ||
    last < first ||
    last >= 2 ** 32
  ) {
    throw new Error(`Bundle payload ${where} must have non-negative integers first <= last < 2^32`);
  }
  return {first, last};
}

function validateKeys(value: unknown): KeyPayload[] {
  if (!Array.isArray(value)) throw new Error("Bundle payload keys must be an array");
  return value.map((key: unknown, i): KeyPayload => {
    if (!isObject(key)) throw new Error(`Bundle payload keys[${i}] must be an object`);
    if (key.scheme === "leanxmss") {
      assertKnownFields(
        key,
        ["scheme", "keystore", "password", "xmssLeaves", "vrfSlots", "account", "xmssCacheUrl", "vrfStateUrl"],
        `keys[${i}]`
      );
      if (!isObject(key.keystore)) throw new Error(`Bundle payload keys[${i}] needs a keystore`);
      if (typeof key.password !== "string") throw new Error(`Bundle payload keys[${i}].password must be a string`);
      const xmssLeaves = validateXmssRange(key.xmssLeaves, `keys[${i}].xmssLeaves`);
      const vrfSlots = validateXmssRange(key.vrfSlots, `keys[${i}].vrfSlots`);
      const out: KeyPayload = {
        scheme: "leanxmss",
        keystore: key.keystore,
        password: key.password,
        xmssLeaves,
        vrfSlots,
      };
      if (key.account !== undefined) {
        if (typeof key.account !== "number" || !Number.isSafeInteger(key.account) || key.account < 0) {
          throw new Error(`Bundle payload keys[${i}].account must be a non-negative integer`);
        }
        out.account = key.account;
      }
      if (key.xmssCacheUrl !== undefined) {
        if (typeof key.xmssCacheUrl !== "string" || key.xmssCacheUrl === "") {
          throw new Error(`Bundle payload keys[${i}].xmssCacheUrl must be a non-empty string`);
        }
        out.xmssCacheUrl = key.xmssCacheUrl;
      }
      if (key.vrfStateUrl !== undefined) {
        if (typeof key.vrfStateUrl !== "string" || key.vrfStateUrl === "") {
          throw new Error(`Bundle payload keys[${i}].vrfStateUrl must be a non-empty string`);
        }
        out.vrfStateUrl = key.vrfStateUrl;
      }
      return out;
    }
    if (key.scheme !== "bls12381") throw new Error(`Bundle payload keys[${i}].scheme is not supported`);
    if (key.secretKey !== undefined) {
      assertKnownFields(key, ["scheme", "secretKey"], `keys[${i}]`);
      if (typeof key.secretKey !== "string" || !SECRET_KEY_HEX.test(key.secretKey)) {
        throw new Error(`Bundle payload keys[${i}].secretKey must be 0x-prefixed hex of 32 bytes`);
      }
      return {scheme: "bls12381", secretKey: key.secretKey};
    }
    assertKnownFields(key, ["scheme", "keystore", "password"], `keys[${i}]`);
    if (!isObject(key.keystore)) throw new Error(`Bundle payload keys[${i}] needs a secretKey or a keystore`);
    if (typeof key.password !== "string") throw new Error(`Bundle payload keys[${i}].password must be a string`);
    return {scheme: "bls12381", keystore: key.keystore, password: key.password};
  });
}

/**
 * Merge the payloads of all bundles (04): `keys` are concatenated; every other field must
 * appear at least once (`api` and `clock` may be absent) and be identical wherever it appears.
 */
export function mergePayloads(payloads: BundlePayload[]): SignerConfig {
  const network = mergeIdentical(payloads, "network");
  const store = mergeIdentical(payloads, "store");
  const api = mergeIdentical(payloads, "api");
  const clock = mergeIdentical(payloads, "clock");
  const pq = mergeIdentical(payloads, "pq");
  const keys = payloads.flatMap((p) => p.keys ?? []);
  if (network === undefined) throw new Error("No bundle has a network field");
  if (store === undefined) throw new Error("No bundle has a store field");
  if (keys.length === 0) throw new Error("No bundle has keys");
  return {
    network,
    store,
    api: api ?? {},
    ...(clock !== undefined && {clock}),
    ...(pq !== undefined && {pq}),
    keys,
  };
}

function mergeIdentical<K extends "network" | "store" | "api" | "clock" | "pq">(
  payloads: BundlePayload[],
  field: K
): BundlePayload[K] | undefined {
  let found: BundlePayload[K] | undefined;
  for (const payload of payloads) {
    const value = payload[field];
    if (value === undefined) continue;
    if (found === undefined) {
      found = value;
    } else if (canonicalJson(found) !== canonicalJson(value)) {
      throw new Error(`Bundles disagree on the ${field} field`);
    }
  }
  return found;
}

/** JSON with object keys sorted, so equal values give equal strings */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v
  );
}

function assertKnownFields(obj: Record<string, unknown>, known: string[], where: string): void {
  for (const field of Object.keys(obj)) {
    if (!known.includes(field)) throw new Error(`Bundle ${where} has an unknown field: ${field}`);
  }
}
