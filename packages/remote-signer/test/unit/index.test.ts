import {describe, expect, it} from "vitest";
import {name} from "../../src/index.js";

describe("remote-signer", () => {
  it("should export package name", () => {
    expect(name).toBe("@chainsafe/remote-signer");
  });
});
