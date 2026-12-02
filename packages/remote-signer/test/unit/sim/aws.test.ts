import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {readStateBackend} from "../../sim/aws.js";

describe("private simulation backend guard", () => {
  let directory: string;
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "signer-backend-"));
    fs.mkdirSync(path.join(directory, ".terraform"));
  });
  afterEach(() => fs.rmSync(directory, {recursive: true, force: true}));

  function metadata(overrides: Record<string, unknown> = {}): void {
    fs.writeFileSync(
      path.join(directory, ".terraform/terraform.tfstate"),
      JSON.stringify({
        backend: {
          type: "s3",
          config: {
            region: "us-east-2",
            encrypt: true,
            use_lockfile: true,
            allowed_account_ids: ["123456789012"],
            bucket: "example-state-bucket",
            key: "deployments/test.tfstate",
            ...overrides,
          },
        },
      })
    );
  }

  it("uses the locally pinned account and state address", () => {
    metadata();
    expect(readStateBackend(directory)).toEqual({
      account: "123456789012",
      bucket: "example-state-bucket",
      key: "deployments/test.tfstate",
    });
  });

  it.each(
    [undefined, [], ["123456789012", "210987654321"], ["*"], [123456789012]].map((allowedAccountIds) => ({
      allowedAccountIds,
    }))
  )("refuses an absent, ambiguous or invalid account pin: %j", ({allowedAccountIds}) => {
    metadata({allowed_account_ids: allowedAccountIds});
    expect(() => readStateBackend(directory)).toThrow();
  });

  it.each([{encrypt: false}, {use_lockfile: false}, {region: "us-east-1"}, {bucket: ""}, {key: ""}])(
    "refuses unsafe or incomplete backend settings: %j",
    (overrides) => {
      metadata(overrides);
      expect(() => readStateBackend(directory)).toThrow();
    }
  );
});
