import {describe, expect, it} from "vitest";
import {SignerError, SignerErrorCode, isSignerError} from "../../src/util/errors.ts";

describe("SignerError", () => {
  it("carries a code and a message", () => {
    const e = new SignerError(SignerErrorCode.BAD_REQUEST, "bad");
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe(SignerErrorCode.BAD_REQUEST);
    expect(e.message).toBe("bad");
    expect(e.name).toBe("SignerError");
    expect(isSignerError(e)).toBe(true);
    expect(isSignerError(new Error("x"))).toBe(false);
  });

  it("keeps the cause", () => {
    const cause = new Error("inner");
    const e = new SignerError(SignerErrorCode.STORE_UNAVAILABLE, "outer", {cause});
    expect(e.cause).toBe(cause);
  });
});
