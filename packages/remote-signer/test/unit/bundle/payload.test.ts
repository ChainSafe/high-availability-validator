import {describe, expect, it} from "vitest";
import {canonicalJson, validatePayload} from "../../../src/bundle/payload.js";

const ROOT = `0x${"11".repeat(32)}`;
const PEM_CERT = "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n";
const PEM_KEY = "-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----\n";

describe("validatePayload", () => {
  it("accepts a full payload", () => {
    const payload = {
      network: {genesisValidatorsRoot: ROOT, genesisTime: 1606824023, chainConfig: "mainnet"},
      store: {type: "file", dir: "/data"},
      api: {tls: {cert: PEM_CERT, key: PEM_KEY}, auth: {signing: ["ab".repeat(32)], admin: []}},
      keys: [
        {scheme: "bls12381", secretKey: `0x${"01".repeat(32)}`},
        {scheme: "bls12381", keystore: {version: 4}, password: "p"},
      ],
      interchange: null,
    };
    const {interchange: _, ...expected} = payload;
    expect(validatePayload(payload)).toEqual(expected);
  });

  it("accepts an inline chain config", () => {
    const network = {genesisValidatorsRoot: ROOT, genesisTime: 0, chainConfig: {SECONDS_PER_SLOT: "6"}};
    expect(validatePayload({network}).network).toEqual(network);
  });

  it.each([
    ["unknown top-level field", {extra: 1}, "unknown field: extra"],
    [
      "uppercase root",
      {network: {genesisValidatorsRoot: ROOT.toUpperCase(), genesisTime: 1, chainConfig: "mainnet"}},
      "genesisValidatorsRoot",
    ],
    [
      "fractional genesis time",
      {network: {genesisValidatorsRoot: ROOT, genesisTime: 1.5, chainConfig: "mainnet"}},
      "genesisTime",
    ],
    [
      "unknown network name",
      {network: {genesisValidatorsRoot: ROOT, genesisTime: 1, chainConfig: "nope"}},
      "not a known network",
    ],
    [
      "inherited network name",
      {network: {genesisValidatorsRoot: ROOT, genesisTime: 1, chainConfig: "toString"}},
      "not a known network",
    ],
    ["unsupported store", {store: {type: "floppy"}}, "store.type is not supported"],
    ["file store without dir", {store: {type: "file"}}, "store.dir"],
    ["encrypted TLS key", {api: {tls: {cert: PEM_CERT, key: "-----BEGIN ENCRYPTED PRIVATE KEY-----"}}}, "api.tls.key"],
    ["token instead of hash", {api: {auth: {signing: ["secret-token"]}}}, "api.auth.signing"],
    ["unknown role", {api: {auth: {root: []}}}, "unknown field: root"],
    ["short secret key", {keys: [{scheme: "bls12381", secretKey: "0x01"}]}, "keys[0].secretKey"],
    ["unknown scheme", {keys: [{scheme: "ed25519", secretKey: "0x01"}]}, "keys[0].scheme"],
    ["keystore without password", {keys: [{scheme: "bls12381", keystore: {}}]}, "keys[0].password"],
    ["interchange", {interchange: {metadata: {}}}, "interchange is not supported yet"],
  ])("rejects %s", (_name, payload, message) => {
    expect(() => validatePayload(payload)).toThrow(message);
  });

  it("never puts a secret key in an error message", () => {
    const secretKey = `0x${"zz".repeat(32)}`;
    try {
      validatePayload({keys: [{scheme: "bls12381", secretKey}]});
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain("zz");
    }
  });
});

describe("canonicalJson", () => {
  it("ignores key order at every depth", () => {
    expect(canonicalJson({a: 1, b: {c: [1, {d: 2, e: 3}], f: 4}})).toBe(
      canonicalJson({b: {f: 4, c: [1, {e: 3, d: 2}]}, a: 1})
    );
  });

  it("keeps array order", () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});

describe("validatePayload, postgres store", () => {
  const PASSWORD = "s3cr3t-Passw0rd!";
  const store = {
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "signer",
    user: "signer",
    password: PASSWORD,
  };

  it("accepts the required fields", () => {
    expect(validatePayload({store}).store).toEqual(store);
  });

  it("accepts TLS and table names", () => {
    const full = {
      ...store,
      host: "10.0.0.5",
      tls: {ca: PEM_CERT, serverName: "db.internal"},
      slashingTable: "signer.slashing_records",
      historyTable: "signing_history",
    };
    expect(validatePayload({store: full}).store).toEqual(full);
  });

  it.each([
    ["unknown field", {...store, sslmode: "disable"}, "unknown field: sslmode"],
    ["a unix socket path as host", {...store, host: "/var/run/postgresql"}, "store.host"],
    ["a host with a space", {...store, host: "db internal"}, "store.host"],
    ["port 0", {...store, port: 0}, "store.port"],
    ["a string port", {...store, port: "5432"}, "store.port"],
    ["a missing database", {...store, database: undefined}, "store.database"],
    ["a quoted user", {...store, user: 'signer"; DROP'}, "store.user"],
    ["a missing password", {...store, password: undefined}, "store.password"],
    ["an empty password", {...store, password: ""}, "store.password"],
    ["a password with a space", {...store, password: "two words"}, "store.password"],
    ["a non-ASCII password", {...store, password: "pässword"}, "store.password"],
    ["TLS without a CA", {...store, tls: {}}, "store.tls.ca"],
    ["a CA that is not PEM", {...store, tls: {ca: "ca.pem"}}, "store.tls.ca"],
    ["an unknown TLS field", {...store, tls: {ca: PEM_CERT, rejectUnauthorized: false}}, "unknown field"],
    ["a bad server name", {...store, tls: {ca: PEM_CERT, serverName: "a b"}}, "store.tls.serverName"],
    ["a table name with SQL in it", {...store, slashingTable: "t; DROP TABLE x"}, "store.slashingTable"],
    ["a quoted history table", {...store, historyTable: '"History"'}, "store.historyTable"],
  ])("rejects %s", (_name, bad, message) => {
    expect(() => validatePayload({store: bad})).toThrow(message);
  });

  it("never puts the password in an error message", () => {
    for (const bad of [
      {...store, port: -1},
      {...store, password: `${PASSWORD} ${PASSWORD}`},
      {...store, tls: {ca: PASSWORD}},
    ]) {
      let message = "";
      try {
        validatePayload({store: bad});
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(PASSWORD);
    }
  });
});
