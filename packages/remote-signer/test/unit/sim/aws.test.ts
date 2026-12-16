import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {inventoryPath, logCloudEvent, readAwsTarget} from "../../sim/aws.js";

describe("explicit AWS simulation inputs", () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "signer-sim-"));
    vi.stubEnv("AWS_EXPECTED_ACCOUNT_ID", "123456789012");
    vi.stubEnv("AWS_REGION", "eu-west-1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(directory, {recursive: true, force: true});
  });

  it("accepts an explicit target without Terraform metadata or an AWS profile", () => {
    vi.stubEnv("AWS_PROFILE", undefined);
    expect(readAwsTarget()).toEqual({account: "123456789012", region: "eu-west-1"});
  });

  it.each([undefined, "", "*", "12345678901", "123456789012,210987654321"])(
    "refuses an absent or ambiguous account: %s",
    (account) => {
      vi.stubEnv("AWS_EXPECTED_ACCOUNT_ID", account);
      expect(() => readAwsTarget()).toThrow();
    }
  );

  it.each([undefined, "", "us-east-2; echo invalid"])("refuses an invalid region: %s", (region) => {
    vi.stubEnv("AWS_REGION", region);
    expect(() => readAwsTarget()).toThrow();
  });

  it("requires an explicit absolute inventory path", () => {
    vi.stubEnv("SIM_INVENTORY", "inventory.json");
    expect(() => inventoryPath()).toThrow();
    const inventory = path.join(directory, "inventory.json");
    vi.stubEnv("SIM_INVENTORY", inventory);
    expect(inventoryPath()).toBe(inventory);
  });

  it("preserves lifecycle events at the selected private journal path", () => {
    const journal = path.join(directory, "resources.jsonl");
    vi.stubEnv("AWS_RESOURCE_LOG", journal);
    logCloudEvent("test", "create", "instance", "i-example");
    logCloudEvent("test", "delete", "instance", "i-example");
    const events = fs
      .readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.map((event) => event.action)).toEqual(["create", "delete"]);
    expect(fs.statSync(journal).mode & 0o777).toBe(0o600);
  });

  it("refuses a missing journal path or a symlink", () => {
    vi.stubEnv("AWS_RESOURCE_LOG", undefined);
    expect(() => logCloudEvent("test", "create", "instance", "i-example")).toThrow();
    const target = path.join(directory, "target");
    const link = path.join(directory, "link");
    fs.writeFileSync(target, "preserve");
    fs.symlinkSync(target, link);
    vi.stubEnv("AWS_RESOURCE_LOG", link);
    expect(() => logCloudEvent("test", "create", "instance", "i-example")).toThrow();
    expect(fs.readFileSync(target, "utf8")).toBe("preserve");
  });
});
