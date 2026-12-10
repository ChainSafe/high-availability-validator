import {describe, expect, it} from "vitest";
import {assertExposureAllowed} from "../../../src/node/signerNode.js";
import {testLaunchConfig, testSignerConfig} from "../../utils/node.js";

// The tests that boot a SignerNode and call it over HTTP are in test/e2e-mainnet/node/signerNode.test.ts

describe("assertExposureAllowed", () => {
  const tlsAndAuth = {tls: {cert: "c", key: "k"}, auth: {signing: []}};
  const off = (host: string, extra = {}) => testLaunchConfig({api: {host, port: 9000}, ...extra});

  it("allows a loopback API without TLS or tokens", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "::1", "localhost"]) {
      expect(() => assertExposureAllowed(off(host), testSignerConfig())).not.toThrow();
    }
  });

  it("refuses a non-loopback API without TLS or without tokens", () => {
    expect(() => assertExposureAllowed(off("0.0.0.0"), testSignerConfig())).toThrow("no TLS and no bearer tokens");
    expect(() => assertExposureAllowed(off("10.0.0.1"), testSignerConfig({api: {tls: tlsAndAuth.tls}}))).toThrow(
      "no bearer tokens"
    );
    expect(() => assertExposureAllowed(off("::"), testSignerConfig({api: {auth: {}}}))).toThrow("no TLS");
  });

  it("allows it with --dangerously-insecure, and without the flag when both are set", () => {
    expect(() => assertExposureAllowed(off("0.0.0.0", {dangerouslyInsecure: true}), testSignerConfig())).not.toThrow();
    expect(() => assertExposureAllowed(off("0.0.0.0"), testSignerConfig({api: tlsAndAuth}))).not.toThrow();
  });

  it("requires TLS and tokens in a TEE, whatever the flag says", () => {
    const launch = off("127.0.0.1", {tee: "nitro", dangerouslyInsecure: true});
    expect(() => assertExposureAllowed(launch, testSignerConfig())).toThrow(
      "needs TLS and bearer tokens with --tee nitro"
    );
    expect(() => assertExposureAllowed(launch, testSignerConfig({api: tlsAndAuth}))).not.toThrow();
  });
});
