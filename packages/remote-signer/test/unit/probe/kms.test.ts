import {describe, expect, it} from "vitest";
import {NonePlatform} from "../../../src/platform/none.js";
import {createKmsProbe} from "../../probe/kms.js";

// The test that needs openssl is in test/e2e-mainnet/probe/kms.test.ts

describe("probe KMS recipient", () => {
  it("cannot decrypt without a recipient", async () => {
    await expect(createKmsProbe(new NonePlatform()).decrypt(Buffer.from("invalid"))).rejects.toThrow(
      "No current recipient"
    );
  });
});
