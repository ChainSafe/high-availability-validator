import {describe, expect, it} from "vitest";
import {nsm, vsock} from "../src/index.js";

describe("index", () => {
  it("exports the vsock and nsm namespaces", () => {
    expect(vsock.connect).toBeTypeOf("function");
    expect(vsock.listen).toBeTypeOf("function");
    expect(nsm.attest).toBeTypeOf("function");
  });

  it("reports support for the current platform", () => {
    const linux = process.platform === "linux";
    expect(vsock.supported).toBe(linux);
    expect(nsm.supported).toBe(linux);
  });
});
