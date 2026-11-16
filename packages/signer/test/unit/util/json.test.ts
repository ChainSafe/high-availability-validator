import {describe, expect, it} from "vitest";
import {RecordDecodeError} from "../../../src/util/errors.js";
import {asArray, asObject, asRoot, asUint, encodeJson, isPlainObject, parseJson} from "../../../src/util/json.js";

describe("util / json", () => {
  it("encodeJson and parseJson round trip through UTF-8", () => {
    const value = {a: "1", b: ["x", null], c: {d: "é"}};
    expect(parseJson(encodeJson(value))).toEqual(value);
  });

  it("parseJson rejects invalid UTF-8 and invalid JSON", () => {
    expect(() => parseJson(new Uint8Array([0xff, 0xfe]))).toThrow(RecordDecodeError);
    expect(() => parseJson(new TextEncoder().encode("{"))).toThrow(RecordDecodeError);
  });

  it("isPlainObject: objects only, not null or arrays", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject("x")).toBe(false);
  });

  it("asObject requires exactly the given keys", () => {
    expect(asObject({a: 1, b: 2}, ["a", "b"], "x")).toEqual({a: 1, b: 2});
    expect(() => asObject({a: 1}, ["a", "b"], "x")).toThrow(RecordDecodeError);
    expect(() => asObject({a: 1, b: 2, c: 3}, ["a", "b"], "x")).toThrow(RecordDecodeError);
    expect(() => asObject([], [], "x")).toThrow(RecordDecodeError);
  });

  it("asUint accepts canonical decimal strings in the safe integer range", () => {
    expect(asUint("0", "x")).toBe(0);
    expect(asUint("9007199254740991", "x")).toBe(Number.MAX_SAFE_INTEGER);
    for (const bad of [1, "01", "-1", "1.5", "1e3", "", " 1", "9007199254740992"]) {
      expect(() => asUint(bad, "x")).toThrow(RecordDecodeError);
    }
  });

  it("asRoot accepts 32 byte 0x-hex only", () => {
    expect(asRoot("0x" + "ab".repeat(32), "x")).toEqual(new Uint8Array(32).fill(0xab));
    for (const bad of ["ab".repeat(32), "0x" + "ab".repeat(31), "0x" + "zz".repeat(32), 5, null]) {
      expect(() => asRoot(bad, "x")).toThrow(RecordDecodeError);
    }
  });

  it("asArray accepts arrays only", () => {
    expect(asArray([1], "x")).toEqual([1]);
    expect(() => asArray({}, "x")).toThrow(RecordDecodeError);
  });
});
