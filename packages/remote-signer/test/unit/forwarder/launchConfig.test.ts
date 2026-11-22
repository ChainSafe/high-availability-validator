import {describe, expect, it} from "vitest";
import {LaunchFilesSource, parseEnclaveLaunchConfig} from "../../../src/forwarder/launchConfig.js";
import {EnclaveLaunchConfig} from "../../../src/forwarder/protocol.js";

function valid(): EnclaveLaunchConfig {
  return {
    tee: "mock",
    bundleUris: ["./bundle.json"],
    files: [{uri: "./bundle.json", bytes: Buffer.from("ciphertext").toString("base64")}],
    api: {port: 9000},
    metrics: {enabled: true, port: 8008},
    logLevel: "info",
    history: {enabled: true, retentionDays: 0},
  };
}

describe("enclave launch config", () => {
  it("accepts what the forwarder sends", () => {
    expect(parseEnclaveLaunchConfig(JSON.parse(JSON.stringify(valid())))).toEqual(valid());
  });

  const invalid: [string, (config: any) => void][] = [
    ["an unknown field", (c) => (c.dangerouslyInsecure = true)],
    ["an unknown nested field", (c) => (c.api.host = "0.0.0.0")],
    ["too many bundles", (c) => (c.bundleUris = Array.from({length: 65}, (_, i) => `b${i}`))],
    ["a bundle URI that is not a string", (c) => (c.bundleUris = [1])],
    ["an overlong bundle URI", (c) => (c.bundleUris = ["x".repeat(2049)])],
    ["files that are not a list", (c) => (c.files = {})],
    ["a file without bytes", (c) => (c.files = [{uri: "a"}])],
    ["file bytes that are not base64", (c) => (c.files = [{uri: "a", bytes: "not base64!"}])],
    ["an unknown file field", (c) => (c.files = [{uri: "a", bytes: "", path: "/etc/passwd"}])],
    ["a port out of range", (c) => (c.api.port = 65536)],
    ["a fractional port", (c) => (c.metrics.port = 80.5)],
    ["a port as a string", (c) => (c.api.port = "9000")],
    ["metrics.enabled that is not a boolean", (c) => (c.metrics.enabled = "yes")],
    ["an unknown log level", (c) => (c.logLevel = "everything")],
    ["negative retention", (c) => (c.history.retentionDays = -1)],
    ["infinite retention", (c) => (c.history.retentionDays = Number.POSITIVE_INFINITY)],
    ["a missing section", (c) => delete c.history],
    ["tee that is not a string", (c) => (c.tee = 1)],
  ];
  it.each(invalid)("refuses %s", (_name, mutate) => {
    const config = valid();
    mutate(config);
    expect(() => parseEnclaveLaunchConfig(config)).toThrow();
  });

  it("accepts a launch config that names no bundle: the probe image takes none", () => {
    const config = {...valid(), bundleUris: [], files: []};
    expect(parseEnclaveLaunchConfig(config).bundleUris).toEqual([]);
  });

  describe("credentials", () => {
    const credentials = {accessKeyId: "ASIAEXAMPLE", secretAccessKey: "secret/key+1", sessionToken: "token=="};

    it("accepts the instance role credentials", () => {
      expect(parseEnclaveLaunchConfig({...valid(), credentials}).credentials).toEqual(credentials);
      expect(parseEnclaveLaunchConfig(valid()).credentials).toBeUndefined();
    });

    it.each([
      ["a missing field", {accessKeyId: "a", secretAccessKey: "b"}],
      ["an extra field", {...credentials, expiration: "2026-11-22T16:00:00Z"}],
      ["an empty value", {...credentials, sessionToken: ""}],
      ["a value that would break an HTTP header", {...credentials, sessionToken: "token\r\nHost: evil"}],
      ["a value with a space", {...credentials, accessKeyId: "ASIA EXAMPLE"}],
      ["a value that is not a string", {...credentials, secretAccessKey: 1}],
      ["a list", [credentials]],
    ])("refuses %s without echoing it", (_name, value) => {
      let message = "";
      try {
        parseEnclaveLaunchConfig({...valid(), credentials: value});
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain("secret/key+1");
      expect(message).not.toContain("evil");
    });
  });

  it("refuses values that are not objects", () => {
    for (const value of [null, undefined, [], "config", 1]) {
      expect(() => parseEnclaveLaunchConfig(value)).toThrow();
    }
  });

  it("serves the bundles the forwarder sent and nothing else", async () => {
    const source = new LaunchFilesSource(valid().files);
    expect(source.has("./bundle.json")).toBe(true);
    expect(Buffer.from(await source.fetch("./bundle.json")).toString()).toBe("ciphertext");
    expect(source.has("./other.json")).toBe(false);
    await expect(source.fetch("./other.json")).rejects.toThrow("sent no bytes");
  });
});
