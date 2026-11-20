import {networksChainConfig} from "@lodestar/config/networks";
import {isObject} from "./envelope.js";
import {
  ApiPayload,
  AuthPayload,
  BundlePayload,
  KeyPayload,
  NetworkPayload,
  SignerConfig,
  StorePayload,
  TlsPayload,
} from "./types.js";

// Payload validation and the multi-bundle merge (04). The payload is trusted only after
// decryption, but it is still operator input: every field is checked before use.

const ROOT_HEX = /^0x[0-9a-f]{64}$/;
const SECRET_KEY_HEX = /^0x[0-9a-fA-F]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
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
    default:
      throw new Error(`Bundle payload store.type is not supported: ${value.type}`);
  }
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
 * Merge independently encrypted objects. Keys concatenate; repeated configuration must
 * agree. TLS and each API authorization role can be published and rotated separately.
 */
export function mergePayloads(payloads: BundlePayload[]): SignerConfig {
  const network = mergeIdentical(payloads, "network");
  const store = mergeIdentical(payloads, "store");
  const tls = mergeValues(
    payloads.map((p) => p.api?.tls),
    "api.tls"
  );
  const signing = mergeValues(
    payloads.map((p) => p.api?.auth?.signing),
    "api.auth.signing"
  );
  const admin = mergeValues(
    payloads.map((p) => p.api?.auth?.admin),
    "api.auth.admin"
  );
  const api: ApiPayload = {};
  if (tls !== undefined) api.tls = tls;
  if (signing !== undefined || admin !== undefined) {
    api.auth = {};
    if (signing !== undefined) api.auth.signing = signing;
    if (admin !== undefined) api.auth.admin = admin;
  }
  const keys = payloads.flatMap((p) => p.keys ?? []);
  if (network === undefined) throw new Error("No bundle has a network field");
  if (store === undefined) throw new Error("No bundle has a store field");
  if (keys.length === 0) throw new Error("No bundle has keys");
  return {network, store, api, keys};
}

function mergeIdentical<K extends "network" | "store">(
  payloads: BundlePayload[],
  field: K
): BundlePayload[K] | undefined {
  return mergeValues(
    payloads.map((p) => p[field]),
    field
  );
}

function mergeValues<T>(values: (T | undefined)[], field: string): T | undefined {
  let found: T | undefined;
  for (const value of values) {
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
