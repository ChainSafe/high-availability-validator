import {networksChainConfig} from "@lodestar/config/networks";
import {isObject} from "./envelope.js";
import {
  ApiPayload,
  AuthPayload,
  BundlePayload,
  KeyPayload,
  NetworkPayload,
  PostgresStorePayload,
  SignerConfig,
  StorePayload,
  TlsPayload,
} from "./types.js";

// Payload validation and the multi-bundle merge (04). The payload is trusted only after
// decryption, but it is still operator input: every field is checked before use.

const ROOT_HEX = /^0x[0-9a-f]{64}$/;
const SECRET_KEY_HEX = /^0x[0-9a-fA-F]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** A DNS name or an IP literal: what a forwarder `CONNECT` line can carry (05) */
const HOST = /^[A-Za-z0-9._:-]{1,253}$/;
/** PostgreSQL truncates identifiers to 63 bytes */
const PG_NAME = /^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/;
/** Printable ASCII: SCRAM's password normalisation (RFC 5802 SASLprep) leaves it unchanged */
const PG_PASSWORD = /^[\x21-\x7e]{1,1024}$/;
/** As `@lodestar/signer`'s postgres backends: a plain identifier, optionally schema-qualified */
const PG_TABLE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const PAYLOAD_FIELDS = ["network", "store", "api", "keys", "interchange"];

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
    case "postgres":
      return validatePostgresStore(value);
    default:
      throw new Error(`Bundle payload store.type is not supported: ${value.type}`);
  }
}

function validatePostgresStore(value: Record<string, unknown>): PostgresStorePayload {
  assertKnownFields(
    value,
    ["type", "host", "port", "database", "user", "password", "tls", "slashingTable", "historyTable"],
    "store"
  );
  const {host, port, database, user, password, tls, slashingTable, historyTable} = value;
  if (typeof host !== "string" || !HOST.test(host)) {
    throw new Error("Bundle payload store.host must be a DNS name or an IP address");
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Bundle payload store.port must be an integer from 1 to 65535");
  }
  for (const [name, field] of [
    ["database", database],
    ["user", user],
  ] as const) {
    if (typeof field !== "string" || !PG_NAME.test(field)) {
      throw new Error(`Bundle payload store.${name} must be a PostgreSQL name of letters, digits, _ $ -`);
    }
  }
  if (typeof password !== "string" || !PG_PASSWORD.test(password)) {
    throw new Error("Bundle payload store.password must be 1 to 1024 printable ASCII characters without spaces");
  }
  const store: PostgresStorePayload = {
    type: "postgres",
    host,
    port,
    database: database as string,
    user: user as string,
    password,
  };
  if (tls !== undefined) {
    if (!isObject(tls)) throw new Error("Bundle payload store.tls must be an object");
    assertKnownFields(tls, ["ca", "serverName"], "store.tls");
    if (typeof tls.ca !== "string" || !tls.ca.includes("-----BEGIN CERTIFICATE-----")) {
      throw new Error("Bundle payload store.tls.ca must be PEM certificates");
    }
    store.tls = {ca: tls.ca};
    if (tls.serverName !== undefined) {
      if (typeof tls.serverName !== "string" || !HOST.test(tls.serverName)) {
        throw new Error("Bundle payload store.tls.serverName must be a DNS name or an IP address");
      }
      store.tls.serverName = tls.serverName;
    }
  }
  for (const [name, table] of [
    ["slashingTable", slashingTable],
    ["historyTable", historyTable],
  ] as const) {
    if (table === undefined) continue;
    if (typeof table !== "string" || !PG_TABLE.test(table)) {
      throw new Error(`Bundle payload store.${name} must be a table name, optionally schema-qualified`);
    }
    store[name] = table;
  }
  return store;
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

function validateKeys(value: unknown): KeyPayload[] {
  if (!Array.isArray(value)) throw new Error("Bundle payload keys must be an array");
  return value.map((key: unknown, i): KeyPayload => {
    if (!isObject(key)) throw new Error(`Bundle payload keys[${i}] must be an object`);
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
 * appear at least once (`api` may be absent) and be identical wherever it appears.
 */
export function mergePayloads(payloads: BundlePayload[]): SignerConfig {
  const network = mergeIdentical(payloads, "network");
  const store = mergeIdentical(payloads, "store");
  const api = mergeIdentical(payloads, "api");
  const keys = payloads.flatMap((p) => p.keys ?? []);
  if (network === undefined) throw new Error("No bundle has a network field");
  if (store === undefined) throw new Error("No bundle has a store field");
  if (keys.length === 0) throw new Error("No bundle has keys");
  return {network, store, api: api ?? {}, keys};
}

function mergeIdentical<K extends "network" | "store" | "api">(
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
