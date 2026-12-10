import {describe, expect, it} from "vitest";
import {ntsKeyExchange} from "../../../src/index.js";
import {FakeNetwork} from "../../utils/ntsServer.js";

// The tests that need an NTS-KE server (TLS on loopback, a CA from openssl) are in
// test/e2e-mainnet/nts/keyExchange.test.ts

const HOST = "ke.example.test";
/** Never read: the dial fails before TLS starts */
const CA_PEM = "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n";
/** No server is added: every dial finds no route */
const network = new FakeNetwork();

function exchange(opts: {host?: string} = {}) {
  return ntsKeyExchange(
    {
      host: opts.host ?? HOST,
      port: 4460,
      transport: network,
      tls: {ca: CA_PEM},
      timeoutMs: 5000,
    },
    new AbortController().signal
  );
}

describe("ntsKeyExchange", () => {
  describe("TLS", () => {
    it("fails when nothing listens", async () => {
      await expect(exchange({host: "nowhere.example.test"})).rejects.toThrow("No route to nowhere.example.test");
    });
  });
});
