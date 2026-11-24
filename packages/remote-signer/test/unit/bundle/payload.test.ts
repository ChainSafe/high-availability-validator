import {describe, expect, it} from "vitest";
import {canonicalJson, validatePayload} from "../../../src/bundle/payload.js";

const ROOT = `0x${"11".repeat(32)}`;
const PEM_CERT = "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n";
const PEM_KEY = "-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----\n";
const SOURCES = ["a", "b", "c", "d"].map((operator) => ({operator, host: `nts.${operator}.example`}));

describe("validatePayload", () => {
  it("accepts a full payload", () => {
    const payload = {
      network: {genesisValidatorsRoot: ROOT, genesisTime: 1606824023, chainConfig: "mainnet"},
      store: {type: "file", dir: "/data"},
      api: {tls: {cert: PEM_CERT, key: PEM_KEY}, auth: {signing: ["ab".repeat(32)], admin: []}},
      clock: {
        sources: [
          {operator: "a", host: "nts.a.example", port: 4461, ntpServers: ["ntp.a.example:123", "*:4123"], ca: PEM_CERT},
          ...SOURCES.slice(1),
        ],
      },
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
    ["unsupported store", {store: {type: "postgres"}}, "store.type is not supported"],
    ["file store without dir", {store: {type: "file"}}, "store.dir"],
    ["encrypted TLS key", {api: {tls: {cert: PEM_CERT, key: "-----BEGIN ENCRYPTED PRIVATE KEY-----"}}}, "api.tls.key"],
    ["token instead of hash", {api: {auth: {signing: ["secret-token"]}}}, "api.auth.signing"],
    ["unknown role", {api: {auth: {root: []}}}, "unknown field: root"],
    ["too few time sources", {clock: {sources: SOURCES.slice(1)}}, "clock.sources must be 4 to 16"],
    [
      "an operator twice",
      {clock: {sources: [...SOURCES.slice(1), {operator: "B", host: "x.example"}]}},
      "more than once",
    ],
    ["time source without host", {clock: {sources: [...SOURCES.slice(1), {operator: "e"}]}}, "clock.sources[3].host"],
    [
      "NTP server without port",
      {clock: {sources: [...SOURCES.slice(1), {operator: "e", host: "e.example", ntpServers: ["e.example"]}]}},
      "clock.sources[3].ntpServers",
    ],
    [
      "unknown time source field",
      {clock: {sources: [...SOURCES.slice(1), {operator: "e", host: "e.example", insecure: true}]}},
      "unknown field: insecure",
    ],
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

describe("validatePayload, dynamodb store", () => {
  const credentials = {
    accessKeyId: "AKIATESTSIGNERSTORE0",
    secretAccessKey: "test/Secret+Access/Key0123456789abcdefgh",
  };
  const store = {
    type: "dynamodb",
    region: "eu-west-1",
    slashingTable: "remote-signer-slashing",
    historyTable: "remote-signer-history",
    credentials,
  };

  it("accepts the smallest and the fullest store", () => {
    expect(validatePayload({store}).store).toEqual(store);
    const full = {
      ...store,
      endpoint: "https://vpce-0123-abcd.dynamodb.eu-west-1.vpce.amazonaws.com",
      ca: PEM_CERT,
      credentials: {...credentials, sessionToken: "IQoJb3JpZ2luX2Vj//token+with/base64=="},
    };
    expect(validatePayload({store: full}).store).toEqual(full);
  });

  it("stores one form of an endpoint, so that two bundles naming the same server agree", () => {
    const endpointOf = (endpoint: string): unknown =>
      (validatePayload({store: {...store, endpoint}}).store as {endpoint?: string}).endpoint;
    expect(endpointOf("https://DynamoDB.eu-west-1.amazonaws.com:443/")).toBe(
      "https://dynamodb.eu-west-1.amazonaws.com"
    );
    expect(endpointOf("http://127.0.0.1:8000")).toBe("http://127.0.0.1:8000");
    expect(endpointOf("https://[::1]:8443")).toBe("https://[::1]:8443");
  });

  it.each([
    ["no region", {...store, region: undefined}, "store.region"],
    ["a region that is a host name", {...store, region: "evil.example.org"}, "store.region"],
    ["an uppercase region", {...store, region: "EU-WEST-1"}, "store.region"],
    ["no table", {...store, slashingTable: undefined}, "store.slashingTable"],
    [
      "a table ARN",
      {...store, slashingTable: "arn:aws:dynamodb:eu-west-1:111122223333:table/t"},
      "store.slashingTable",
    ],
    ["a two-letter table", {...store, slashingTable: "ab"}, "store.slashingTable"],
    ["no history table", {...store, historyTable: undefined}, "store.historyTable"],
    ["a history table with a slash", {...store, historyTable: "a/b"}, "store.historyTable"],
    [
      "one table for records and history",
      {...store, historyTable: store.slashingTable},
      "store.historyTable must be another table than store.slashingTable",
    ],
    [
      "two names that differ in letter case only",
      {...store, historyTable: store.slashingTable.toUpperCase()},
      "store.historyTable must be another table than store.slashingTable",
    ],
    ["an endpoint without a scheme", {...store, endpoint: "dynamodb.eu-west-1.amazonaws.com"}, "store.endpoint"],
    ["an endpoint of another scheme", {...store, endpoint: "ftp://example.org"}, "store.endpoint"],
    ["an endpoint with a path", {...store, endpoint: "https://example.org/prefix"}, "store.endpoint"],
    ["an endpoint with a query", {...store, endpoint: "https://example.org/?x=1"}, "store.endpoint"],
    ["an endpoint with an empty query", {...store, endpoint: "https://example.org?"}, "store.endpoint"],
    ["an endpoint with a user name", {...store, endpoint: "https://user:pw@example.org"}, "store.endpoint"],
    ["an endpoint that is not a string", {...store, endpoint: 8000}, "store.endpoint"],
    ["roots that are not PEM", {...store, ca: "not a certificate"}, "store.ca"],
    [
      "roots for a plaintext endpoint",
      {...store, endpoint: "http://127.0.0.1:8000", ca: PEM_CERT},
      "store.ca needs an https",
    ],
    ["no credentials", {...store, credentials: undefined}, "store.credentials must be an object"],
    ["a short access key ID", {...store, credentials: {...credentials, accessKeyId: "AKIA"}}, "accessKeyId"],
    ["no secret access key", {...store, credentials: {accessKeyId: credentials.accessKeyId}}, "secretAccessKey"],
    [
      "a secret with a line break",
      {...store, credentials: {...credentials, secretAccessKey: "a\nb"}},
      "secretAccessKey",
    ],
    ["an empty session token", {...store, credentials: {...credentials, sessionToken: ""}}, "sessionToken"],
    ["an unknown credentials field", {...store, credentials: {...credentials, profile: "x"}}, "unknown field: profile"],
    ["an unknown store field", {...store, tls: false}, "unknown field: tls"],
  ])("rejects %s", (_name, value, message) => {
    expect(() => validatePayload({store: value})).toThrow(message);
  });

  it("never puts a credential in an error message", () => {
    const secret = "S3cret With A Space";
    for (const bad of [
      {...store, credentials: {...credentials, secretAccessKey: secret}},
      {...store, credentials: {...credentials, sessionToken: secret}},
      {...store, credentials: {...credentials, accessKeyId: secret}},
      {...store, endpoint: `https://user:${secret}@example.org`},
    ]) {
      try {
        validatePayload({store: bad});
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).not.toContain(secret);
        expect((e as Error).message).not.toContain("S3cret");
      }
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
