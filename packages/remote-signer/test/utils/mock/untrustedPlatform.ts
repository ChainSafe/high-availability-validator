import type {Duplex} from "node:stream";
import {AttestOptions, DatagramSocket, Evidence, Listener, TeePlatform} from "../../../src/platform/interface.js";
import {NITRO_EVIDENCE_FORMAT} from "../../../src/platform/nitro.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {encodeFakeNitroDocument} from "./nitroDocument.js";

export interface UntrustedPlatformOptions {
  /**
   * Where each destination the signer asks for really leads: `"host:port"` to a local
   * address. A destination that is not listed is refused, so a test can never reach the
   * real service by accident.
   */
  routes?: Record<string, {host: string; port: number}>;
  /** Format name of the evidence `attest` returns. Default: the Nitro one. */
  evidenceFormat?: string;
}

/**
 * A platform for tests that stands where a Nitro enclave stands: its host is not trusted, so
 * passphrases and local stores are refused, and it can attest. It isolates nothing. Like a
 * forwarder, it decides where a connection really goes; unlike one, it keeps a record.
 */
export class UntrustedPlatform implements TeePlatform {
  readonly name = "untrusted-test";
  readonly hostTrusted = false;
  /** Every destination asked of `dial`, as `"host:port"`, in order */
  readonly dialed: string[] = [];
  /** Every request made to `attest`, in order */
  readonly attested: AttestOptions[] = [];
  private readonly tcp = new NonePlatform();

  constructor(private readonly opts: UntrustedPlatformOptions = {}) {}

  listen(port: number, host: string): Promise<Listener> {
    return this.tcp.listen(port, host);
  }

  dial(host: string, port: number): Promise<Duplex> {
    const destination = `${host}:${port}`;
    this.dialed.push(destination);
    const route = this.opts.routes?.[destination];
    if (route === undefined)
      return Promise.reject(new Error(`Forwarder refused ${destination}: no route in this test`));
    return this.tcp.dial(route.host, route.port);
  }

  dialDatagram(host: string, port: number): Promise<DatagramSocket> {
    return Promise.reject(new Error(`No datagram route to ${host}:${port} in this test`));
  }

  async attest(opts: AttestOptions): Promise<Evidence> {
    this.attested.push(opts);
    return {format: this.opts.evidenceFormat ?? NITRO_EVIDENCE_FORMAT, data: encodeFakeNitroDocument(opts)};
  }
}
