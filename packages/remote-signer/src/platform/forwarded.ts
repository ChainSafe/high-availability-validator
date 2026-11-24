import type {Duplex} from "node:stream";
import {Channel} from "../forwarder/channel.js";
import {datagramsOverStream} from "../forwarder/datagram.js";
import {CONNECT_OK, PROXY_PORT, ProxyKind, formatProxyRequest, readLine} from "../forwarder/protocol.js";
import {AttestOptions, DatagramSocket, Evidence, Listener, TeePlatform} from "./interface.js";
import {ConnectionQueue} from "./none.js";

/** The forwarder resolves the name and connects before it answers */
const CONNECT_TIMEOUT_MS = 30_000;

/**
 * A platform whose network is a forwarder outside the TEE (05): `nitro`.
 * Every stream is untrusted transport; TLS ends in the signer.
 */
export class ForwardedPlatform implements TeePlatform {
  constructor(
    readonly name: string,
    /** Also carries the launch config and the log stream */
    readonly channel: Channel,
    private readonly attestation: (opts: AttestOptions) => Promise<Evidence>,
    /** Only a test platform, which isolates nothing, sets this */
    readonly hostTrusted = false
  ) {}

  /** `host` is ignored: the forwarder owns the address clients connect to */
  async listen(port: number, _host: string): Promise<Listener> {
    const queue = new ConnectionQueue();
    const server = await this.channel.listen(port);
    server.onConnection = (connection) => queue.push(connection);
    return {
      connections: queue,
      port,
      close: async () => {
        queue.end();
        await server.close();
      },
    };
  }

  /**
   * One forwarder connection per outbound stream: `CONNECT <host> <port>`, then raw bytes.
   * The forwarder resolves `host`; a wrong answer fails the caller's TLS handshake.
   */
  dial(host: string, port: number): Promise<Duplex> {
    return this.request("tcp", host, port);
  }

  /**
   * One forwarder connection per association: `UDP <host> <port>`, then framed datagrams.
   * The forwarder resolves `host` and owns the socket: nothing here says who answered.
   */
  async dialDatagram(host: string, port: number): Promise<DatagramSocket> {
    return datagramsOverStream(await this.request("udp", host, port));
  }

  private async request(kind: ProxyKind, host: string, port: number): Promise<Duplex> {
    const request = formatProxyRequest({kind, host, port});
    const stream = await this.channel.connect(PROXY_PORT);
    try {
      stream.write(request);
      const reply = await readLine(stream, CONNECT_TIMEOUT_MS);
      if (reply !== CONNECT_OK) throw new Error(`Forwarder refused ${host}:${port}: ${printable(reply)}`);
      return stream;
    } catch (e) {
      stream.destroy();
      throw e;
    }
  }

  attest(opts: AttestOptions): Promise<Evidence> {
    return this.attestation(opts);
  }
}

/** The reply comes from the untrusted forwarder and ends up in logs */
function printable(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, " ").slice(0, 200);
}
