import {describe, expect, it} from "vitest";
import bindings from "../src/index.js";

describe("bindings", () => {
  it("loads the addon", () => {
    expect(bindings).toBeTypeOf("object");
  });
});
