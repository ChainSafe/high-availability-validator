import {describe, expect, it} from "vitest";
import {isEqualNonZeroRoot, isZeroRoot} from "../../../src/util/roots.js";
import {ZERO_ROOT, root} from "../../utils/roots.js";

describe("util / roots", () => {
  it("isZeroRoot", () => {
    expect(isZeroRoot(ZERO_ROOT)).toBe(true);
    expect(isZeroRoot(root(1))).toBe(false);
    const lastByteSet = new Uint8Array(32);
    lastByteSet[31] = 1;
    expect(isZeroRoot(lastByteSet)).toBe(false);
  });

  it("isEqualNonZeroRoot", () => {
    expect(isEqualNonZeroRoot(root(1), root(1))).toBe(true);
    expect(isEqualNonZeroRoot(root(1), root(2))).toBe(false);
    expect(isEqualNonZeroRoot(ZERO_ROOT, ZERO_ROOT)).toBe(false);
  });
});
