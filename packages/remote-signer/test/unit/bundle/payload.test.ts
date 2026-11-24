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
