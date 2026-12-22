import {describe, expect, it} from "vitest";
import {Validator, ValidatorStore} from "../../src/index.js";

describe("@chainsafe/ha-validator", () => {
  it("exports the scaffolded entry points", () => {
    expect(Validator).toBeTypeOf("function");
    expect(ValidatorStore).toBeTypeOf("function");
  });
});
