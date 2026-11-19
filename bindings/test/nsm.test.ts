import {describe, expect, it} from "vitest";
import * as nsm from "../src/nsm.js";

describe("nsm", () => {
  it("rejects fields that cannot fit one request", () => {
    expect(() => nsm.attest({userData: new Uint8Array(4097)})).toThrow("InputTooLarge");
    // The fields fit the raw byte limit, but CBOR headers and field names do not.
    expect(() => nsm.attest({userData: new Uint8Array(4096)})).toThrow("InputTooLarge");
    expect(() =>
      nsm.attest({nonce: new Uint8Array(2000), publicKey: new Uint8Array(2000), userData: new Uint8Array(2000)})
    ).toThrow("InputTooLarge");
  });

  it("rejects a field that is not a Uint8Array", () => {
    expect(() => nsm.attest({nonce: "abc" as unknown as Uint8Array})).toThrow(TypeError);
  });

  // Inside a Nitro enclave this would return a document; anywhere else on Linux the
  // device is absent.
  it("rejects outside an enclave", async () => {
    await expect(nsm.attest()).rejects.toThrow(/DeviceNotFound|PermissionDenied/);
  });
});
