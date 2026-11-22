import type {Duplex} from "node:stream";

// What the signer and its forwarder say to each other (05 "Forwarder"). The forwarder is
// untrusted: everything the signer reads here is hostile input.

/** Forwarder listens; the signer reads one `EnclaveLaunchConfig` */
export const CONFIG_PORT = 5000;
/** Forwarder listens; the signer asks for one outbound TCP connection per stream */
export const PROXY_PORT = 5001;
/** Forwarder listens; the signer writes its log lines */
export const LOG_PORT = 5002;

/** A `CONNECT` line or its reply. A DNS name is at most 253 characters. */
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

/** A DNS name or an IP literal. No whitespace, so it cannot break the line. */
const HOST = /^[A-Za-z0-9._:-]{1,253}$/;

export function formatConnect(target: ConnectTarget): string {
  assertTarget(target);
  return `CONNECT ${target.host} ${target.port}\n`;
}

/** Parses `CONNECT <host> <port>` (the line without its newline). Throws on anything else. */
export function parseConnect(line: string): ConnectTarget {
  const parts = line.split(" ");
  if (parts.length !== 3 || parts[0] !== "CONNECT" || !/^[1-9][0-9]{0,4}$/.test(parts[2])) {
    throw new Error("Malformed CONNECT line");
  }
  const target = {host: parts[1], port: Number(parts[2])};
  assertTarget(target);
  return target;
}

function assertTarget(target: ConnectTarget): void {
  if (!HOST.test(target.host)) throw new Error("Invalid CONNECT host");
  if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
    throw new Error("Invalid CONNECT port");
  }
}

export const CONNECT_OK = "OK";

/** Reply to a refused or failed `CONNECT`. The message is one printable line. */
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
      const searchFrom = seen.length;
      seen = Buffer.concat([seen, chunk]);
      const index = seen.indexOf(0x0a, searchFrom);
      if (index !== -1) {
        if (index + 1 < seen.length) this.stream.unshift(seen.subarray(index + 1));
        return seen.subarray(0, index);
      }
      if (seen.length > maxBytes) throw new Error(`Line exceeds ${maxBytes} bytes`);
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
