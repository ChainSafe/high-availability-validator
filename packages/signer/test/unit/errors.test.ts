import {describe, expect, it} from "vitest";
import {RecordDecodeError, SignerError, SignerErrorCode, TimeoutError, isSignerError} from "../../src/util/errors.js";

describe("SignerError", () => {
  it("carries a code and a message", () => {
    const e = new SignerError({code: SignerErrorCode.BAD_REQUEST}, "bad");
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe(SignerErrorCode.BAD_REQUEST);
    expect(e.message).toBe("bad");
    expect(e.name).toBe("SignerError");
    expect(isSignerError(e)).toBe(true);
    expect(isSignerError(new Error("x"))).toBe(false);
  });

  it("keeps the cause", () => {
    const cause = new Error("inner");
    const e = new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "outer", {cause});
    expect(e.cause).toBe(cause);
  });

  it("defaults the message to the code", () => {
    expect(new SignerError({code: SignerErrorCode.INTERNAL}).message).toBe(SignerErrorCode.INTERNAL);
  });

  it("TimeoutError is a STORE_UNAVAILABLE SignerError with metadata", () => {
    const e = new TimeoutError(50);
    expect(e).toBeInstanceOf(SignerError);
    expect(e.name).toBe("TimeoutError");
    expect(e.code).toBe(SignerErrorCode.STORE_UNAVAILABLE);
    expect(e.getMetadata()).toEqual({code: SignerErrorCode.STORE_UNAVAILABLE, timeoutMs: 50});
  });

  it("RecordDecodeError is a STORE_UNAVAILABLE SignerError with metadata", () => {
    const e = new RecordDecodeError("Invalid JSON");
    expect(e).toBeInstanceOf(SignerError);
    expect(e.name).toBe("RecordDecodeError");
    expect(e.message).toBe("Invalid JSON");
    expect(e.getMetadata()).toEqual({code: SignerErrorCode.STORE_UNAVAILABLE, reason: "Invalid JSON"});
  });
});
