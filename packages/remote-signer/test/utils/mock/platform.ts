import {ForwardedPlatform} from "../../../src/platform/forwarded.js";
import {AttestOptions, Evidence} from "../../../src/platform/interface.js";
import {UnixChannel} from "./unixChannel.js";

export const MOCK_EVIDENCE_FORMAT = "mock";

/**
 * The signer's platform in tests: behind the same forwarder as on Nitro, over unix sockets in
 * `dir`. No isolation and no real attestation, and the host is trusted: local stores, the
 * host clock and a passphrase are allowed, so a test needs no network.
 */
export function createMockPlatform(dir: string): ForwardedPlatform {
  return new ForwardedPlatform("mock", new UnixChannel(dir, "signer"), mockAttest, true);
}

/** An unsigned document with the fields a real one binds. Proves nothing. */
async function mockAttest(opts: AttestOptions): Promise<Evidence> {
  const document = {
    mock: true,
    publicKey: opts.publicKey === undefined ? null : Buffer.from(opts.publicKey).toString("base64"),
    nonce: opts.nonce === undefined ? null : Buffer.from(opts.nonce).toString("base64"),
  };
  return {format: MOCK_EVIDENCE_FORMAT, data: new TextEncoder().encode(JSON.stringify(document))};
}
