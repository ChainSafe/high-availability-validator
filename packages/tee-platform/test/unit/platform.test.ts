import {describe, expect, it} from "vitest";
import {NotImplementedError, PLATFORM_NAMES, createPlatform, createPlatformHost} from "../../src/index.js";

describe("tee-platform scaffold", () => {
  it.each(PLATFORM_NAMES)("createPlatform(%s) is a stub", async (name) => {
    await expect(createPlatform({name})).rejects.toBeInstanceOf(NotImplementedError);
  });

  it.each(["none", "azure-aci", "gcp-confidential-space"] as const)("%s has no host half", async (name) => {
    await expect(createPlatformHost({name})).rejects.toThrow("has no host half");
  });

  it.each(["nitro-enclave", "nitro-sandbox", "sev-snp", "tdx"] as const)("%s host is a stub", async (name) => {
    await expect(createPlatformHost({name})).rejects.toBeInstanceOf(NotImplementedError);
  });
});
