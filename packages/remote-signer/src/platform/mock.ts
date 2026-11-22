import {UnixChannel} from "../forwarder/channel.js";
import {ForwardedPlatform} from "./forwarded.js";
import {AttestOptions, Evidence} from "./interface.js";

export const MOCK_EVIDENCE_FORMAT = "mock";

/**
 * `--tee mock`: the signer as a child process behind the same forwarder as on Nitro, over unix
 * sockets in `dir`. No isolation and no real attestation: it exists so tests cover the
 * forwarder path without Nitro hardware (05).
 */
export function createMockPlatform(dir: string): ForwardedPlatform {
  return new ForwardedPlatform("mock", new UnixChannel(dir, "signer"), mockAttest);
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
