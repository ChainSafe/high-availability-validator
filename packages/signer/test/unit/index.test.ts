import {describe, expect, it} from "vitest";
import {name} from "../../src/index.js";

describe("signer", () => {
  it("should export package name", () => {
    expect(name).toBe("@lodestar/signer");
  });
});
