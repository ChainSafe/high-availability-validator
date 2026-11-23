import type {Duplex} from "node:stream";

// What the signer and its forwarder say to each other (05 "Forwarder"). The forwarder is
// untrusted: everything the signer reads here is hostile input.

/** Forwarder listens; the signer reads one `EnclaveLaunchConfig` */
export const CONFIG_PORT = 5000;
/** Forwarder listens; the signer asks for one outbound TCP connection or UDP association per stream */
export const PROXY_PORT = 5001;
/**
 * Forwarder listens; the signer writes its log lines. The forwarder writes at most one thing
 * back, `STOP_REQUEST`. The stream ending is how the signer learns its forwarder is gone.
 */
export const LOG_PORT = 5002;
/**
 * Forwarder to signer on the log stream: stop cleanly and exit 0. An enclave takes no signal.
 * From the untrusted side, and harmless: whoever can send it can also end the enclave.
 */
export const STOP_REQUEST = "STOP\n";

/** A request line or its reply. A DNS name is at most 253 characters. */
const MAX_LINE_BYTES = 512;
/** Bundles travel in the launch config; each is at most 64 MiB (04), base64 adds a third */
export const MAX_LAUNCH_CONFIG_BYTES = 512 * 1024 * 1024;
const FRAME_HEADER_BYTES = 4;

/** `LaunchConfig` of 06 as it crosses the channel: JSON, bundle bytes in base64 */
export interface EnclaveLaunchConfig {
  tee: string;
  bundleUris: string[];
  /** Bundle bytes for `file://` URIs, read by the forwarder: the signer has no disk of its own */
  files: {uri: string; bytes: string}[];
  api: {port: number};
  metrics: {enabled: boolean; port: number};
  logLevel: string;
  history: {enabled: boolean; retentionDays: number};
}

/** One message: 4-byte big-endian length, then that many bytes of UTF-8 JSON */
export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Reads one frame. Rejects if the stream ends early, on a larger frame or after `timeoutMs`. */
export async function readFrame(stream: Duplex, maxBytes: number, timeoutMs: number): Promise<unknown> {
  const reader = new StreamReader(stream, timeoutMs);
  try {
    const length = (await reader.readExact(FRAME_HEADER_BYTES)).readUInt32BE(0);
    if (length > maxBytes) throw new Error(`Frame of ${length} bytes exceeds the limit of ${maxBytes}`);
    return JSON.parse((await reader.readExact(length)).toString("utf8"));
  } finally {
    reader.release();
  }
}

/**
 * Reads up to and including the first `\n` and returns the line without it. Bytes after the
 * newline go back to the stream, so whoever reads next (a TLS client, a pipe) sees them.
 */
export async function readLine(stream: Duplex, timeoutMs: number): Promise<string> {
  const reader = new StreamReader(stream, timeoutMs);
  try {
    return (await reader.readUntilNewline(MAX_LINE_BYTES)).toString("utf8");
  } finally {
    reader.release();
  }
}

export interface ConnectTarget {
  host: string;
  port: number;
}

/** What a stream on `PROXY_PORT` carries once the forwarder has answered `OK` */
export type ProxyKind = "tcp" | "udp";

export interface ProxyRequest extends ConnectTarget {
  kind: ProxyKind;
}

/** A DNS name or an IP literal. No whitespace, so it cannot break the line. */
const HOST = /^[A-Za-z0-9._:-]{1,253}$/;
const VERBS: Record<ProxyKind, string> = {tcp: "CONNECT", udp: "UDP"};

/** `CONNECT <host> <port>`: after `OK` the stream is the TCP connection's bytes */
export function formatConnect(target: ConnectTarget): string {
  return formatProxyRequest({kind: "tcp", ...target});
}

/**
 * `CONNECT <host> <port>` or `UDP <host> <port>`, newline-terminated. After `OK` a `UDP` stream
 * carries datagrams to and from that one address, each as a `datagram.ts` frame.
 */
export function formatProxyRequest(request: ProxyRequest): string {
  assertTarget(request);
  return `${VERBS[request.kind]} ${request.host} ${request.port}\n`;
}

/** Parses a request line (without its newline). Throws on anything else. */
export function parseProxyRequest(line: string): ProxyRequest {
  const parts = line.split(" ");
  const kind = parts[0] === VERBS.tcp ? "tcp" : parts[0] === VERBS.udp ? "udp" : null;
  if (parts.length !== 3 || kind === null || !/^[1-9][0-9]{0,4}$/.test(parts[2])) {
    throw new Error("Malformed proxy request line");
  }
  const request: ProxyRequest = {kind, host: parts[1], port: Number(parts[2])};
  assertTarget(request);
  return request;
}

/** How a destination is written in `--forward.allow`: `host:port` for TCP, `host:port/udp` for UDP */
export function allowKey(request: ProxyRequest): string {
  const destination = `${request.host}:${request.port}`;
  return request.kind === "udp" ? `${destination}/udp` : destination;
}

/**
 * `*:port` and `*:port/udp` allow every host on that port: some NTS operators name a different
 * NTP server address at each key exchange (08).
 */
export function isAllowed(allow: ReadonlySet<string>, request: ProxyRequest): boolean {
  return allow.has(allowKey(request)) || allow.has(allowKey({...request, host: "*"}));
}

function assertTarget(target: ConnectTarget): void {
  if (!HOST.test(target.host)) throw new Error("Invalid proxy request host");
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error("Invalid proxy request port");
  }
}

export const CONNECT_OK = "OK";

/** Reply to a refused or failed request. The message is one printable line. */
export function formatConnectError(message: string): string {
  const printable = message.replace(/[^\x20-\x7e]/g, " ").slice(0, 200);
  return `ERR ${printable}\n`;
}

/**
 * Takes an exact prefix off a stream and leaves the rest for whoever reads next. Reads in
 * paused mode ("readable" + `read()`): once the listener is gone the stream is back in the
 * state a new socket has, so a later "data" listener, a pipe or a TLS wrapper starts it again
 * and no byte is lost in between.
 */
class StreamReader {
  private error: Error | null = null;
  private wake: (() => void) | null = null;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly stream: Duplex,
    timeoutMs: number
  ) {
    stream.on("readable", this.onReadable);
    stream.on("end", this.onEnd);
    stream.on("error", this.onError);
    stream.on("close", this.onEnd);
    this.timer = setTimeout(() => this.fail(new Error("Timed out waiting for the peer")), timeoutMs);
  }

  async readExact(length: number): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    for (;;) {
      // Null until `length` bytes are buffered. After the end it returns what is left.
      const chunk = this.stream.read(length) as Buffer | null;
      if (chunk !== null) {
        if (chunk.length === length) return chunk;
        throw new Error("Peer closed the stream");
      }
      await this.more();
    }
  }

  async readUntilNewline(maxBytes: number): Promise<Buffer> {
    let seen = Buffer.alloc(0);
    for (;;) {
      const chunk = this.stream.read() as Buffer | null;
      if (chunk === null) {
        await this.more();
        continue;
      }
      const index = chunk.indexOf(0x0a);
      const prefix = index === -1 ? chunk : chunk.subarray(0, index);
      if (seen.length + prefix.length > maxBytes) throw new Error(`Line exceeds ${maxBytes} bytes`);
      seen = Buffer.concat([seen, prefix]);
      if (index !== -1) {
        if (index + 1 < chunk.length) this.stream.unshift(chunk.subarray(index + 1));
        return seen;
      }
    }
  }

  release(): void {
    clearTimeout(this.timer);
    this.stream.off("readable", this.onReadable);
    this.stream.off("end", this.onEnd);
    this.stream.off("error", this.onError);
    this.stream.off("close", this.onEnd);
  }

  private readonly onReadable = (): void => this.notify();
  private readonly onEnd = (): void => this.fail(new Error("Peer closed the stream"));
  private readonly onError = (error: Error): void => this.fail(error);

  private fail(error: Error): void {
    this.error ??= error;
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  /** Resolves when more bytes may have arrived; rejects once the stream can give no more */
  private more(): Promise<void> {
    if (this.error !== null) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.wake = () => (this.error !== null ? reject(this.error) : resolve());
    });
  }
}
