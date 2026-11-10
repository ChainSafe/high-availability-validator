import {describe, expect, it} from "vitest";
import {name} from "../../src/index.js";

describe("ha-validator", () => {
  it("should export package name", () => {
    expect(name).toBe("@chainsafe/ha-validator");
  });
});
