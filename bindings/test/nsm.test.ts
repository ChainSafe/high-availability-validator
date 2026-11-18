import {describe, expect, it} from "vitest";
import * as nsm from "../src/nsm.js";

describe("nsm", () => {
  it("rejects fields that cannot fit one request", () => {
    expect(() => nsm.attest({userData: new Uint8Array(4097)})).toThrow("InputTooLarge");
    expect(() =>
      nsm.attest({nonce: new Uint8Array(2000), publicKey: new Uint8Array(2000), userData: new Uint8Array(2000)})
    ).toThrow("InputTooLarge");
  });

  it("rejects a field that is not a Uint8Array", () => {
    expect(() => nsm.attest({nonce: "abc" as unknown as Uint8Array})).toThrow(TypeError);
  });

  it.skipIf(nsm.supported)("rejects where the platform has no NSM driver", async () => {
    await expect(nsm.attest()).rejects.toThrow("Unsupported");
    await expect(nsm.attest({nonce: new Uint8Array(8), userData: null})).rejects.toThrow("Unsupported");
  });

  // Inside a Nitro enclave this would return a document; anywhere else on Linux the
  // device is absent.
  it.runIf(nsm.supported)("rejects outside an enclave", async () => {
    await expect(nsm.attest()).rejects.toThrow(/DeviceNotFound|PermissionDenied/);
  });
});
