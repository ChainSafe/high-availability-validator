import {execFileSync} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {Duplex} from "node:stream";
import tls from "node:tls";
import {sivDecrypt, sivEncrypt} from "../../src/nts/aead.js";
import {
  EF_NTS_AUTHENTICATOR,
  EF_NTS_COOKIE,
  EF_NTS_COOKIE_PLACEHOLDER,
  EF_UNIQUE_IDENTIFIER,
  NTP_HEADER_BYTES,
  NTP_UNIX_EPOCH_OFFSET_S,
  encodeExtensionField,
} from "../../src/nts/packet.js";
import {
  KE_AEAD_ALGORITHM,
  KE_END_OF_MESSAGE,
  KE_NEW_COOKIE,
  KE_NEXT_PROTOCOL,
  KeRecord,
  NTS_EXPORTER_LABEL,
  decodeKeRecords,
  encodeKeRecord,
} from "../../src/nts/records.js";
import {DatagramSocket, NtsTransport} from "../../src/nts/transport.js";

// A complete NTS server for tests: NTS-KE over real TLS 1.3 on loopback, NTP over datagrams
// handed around in memory so a test can drop, delay, replay and forge them.

export interface TestPki {
  caPem: string;
  /** A server certificate for `host`, valid from `notBefore` to `notAfter` (default: yesterday to tomorrow) */
  issue(host: string, validity?: {notBefore: Date; notAfter: Date}): {key: string; cert: string};
  remove(): void;
}

function opensslDate(date: Date): string {
  return `${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
}

/** A throwaway CA made with the system `openssl`, as the remote-signer tests make their certificate */
export function createTestPki(name = "NTS test CA"): TestPki {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nts-pki-"));
  const run = (args: string[]): void => {
    execFileSync("openssl", args, {cwd: dir, stdio: "pipe"});
  };
  fs.writeFileSync(path.join(dir, "index.txt"), "");
  fs.writeFileSync(
    path.join(dir, "ca.cnf"),
    [
      "[ca]",
      "default_ca = test_ca",
      "[test_ca]",
      "dir = .",
      "database = ./index.txt",
      "new_certs_dir = .",
      "certificate = ./ca.pem",
      "private_key = ./ca.key",
      "default_md = sha256",
      "policy = any",
      "unique_subject = no",
      "copy_extensions = none",
      "rand_serial = yes",
      "[any]",
      "commonName = supplied",
      "",
    ].join("\n")
  );
  run([
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-subj",
    `/CN=${name}`,
    "-days",
    "30",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  ]);
  let serial = 0;
  return {
    caPem: fs.readFileSync(path.join(dir, "ca.pem"), "utf8"),
    issue(host, validity) {
      const id = `server-${serial++}`;
      const day = 24 * 3600 * 1000;
      const notBefore = validity?.notBefore ?? new Date(Date.now() - day);
      const notAfter = validity?.notAfter ?? new Date(Date.now() + day);
      fs.writeFileSync(
        path.join(dir, `${id}.ext`),
        `subjectAltName=${net.isIP(host) === 0 ? "DNS" : "IP"}:${host}\nextendedKeyUsage=serverAuth\n`
      );
      run([
        "req",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        `${id}.key`,
        "-out",
        `${id}.csr`,
        "-subj",
        `/CN=${host}`,
      ]);
      run([
        "ca",
        "-batch",
        "-config",
        "ca.cnf",
        "-notext",
        "-startdate",
        opensslDate(notBefore),
        "-enddate",
        opensslDate(notAfter),
        "-extfile",
        `${id}.ext`,
        "-in",
        `${id}.csr`,
        "-out",
        `${id}.pem`,
      ]);
      return {
        key: fs.readFileSync(path.join(dir, `${id}.key`), "utf8"),
        cert: fs.readFileSync(path.join(dir, `${id}.pem`), "utf8"),
      };
    },
    remove: () => fs.rmSync(dir, {recursive: true, force: true}),
  };
}

export class FakeDatagram implements DatagramSocket {
  onMessage: (data: Uint8Array) => void = () => {};
  onClose: (error?: Error) => void = () => {};
  closed = false;
  readonly sent: Buffer[] = [];

  constructor(
    readonly host: string,
    readonly port: number,
    private readonly onSend: (socket: FakeDatagram, data: Buffer) => void
  ) {}

  send(data: Uint8Array): void {
    if (this.closed) return;
    const copy = Buffer.from(data);
    this.sent.push(copy);
    this.onSend(this, copy);
  }

  close(): void {
    this.closed = true;
  }

  /** A datagram from the network. Nothing arrives on a closed socket. */
  deliver(data: Uint8Array): void {
    if (!this.closed) this.onMessage(data);
  }

  fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose(error);
  }
}

interface Session {
  c2sKey: Buffer;
  s2cKey: Buffer;
}

export interface ReplyOptions {
  leap?: number;
  version?: number;
  mode?: number;
  stratum?: number;
  precision?: number;
  rootDelaySeconds?: number;
  rootDispersionSeconds?: number;
  /** Server transmit time, Unix ms */
  timeMs?: number;
  /** Raw transmit timestamp, instead of `timeMs` */
  transmit?: Buffer;
  origin?: Buffer;
  uniqueId?: Buffer;
  /** Number of new cookies. Default: one plus the request's placeholders. */
  cookies?: number;
  /** Key the authenticator is made with. Default: the session's S2C key. */
  key?: Buffer;
  /** Reference ID, for a kiss code with stratum 0 */
  referenceId?: string;
  /** False: no authenticator, no cookies */
  authenticated?: boolean;
  /** Extra plaintext bytes after the cookies inside the authenticator */
  extraPlaintext?: Buffer;
}

export interface ParsedRequest {
  packet: Buffer;
  uniqueId: Buffer;
  cookie: Buffer;
  placeholders: number;
  transmit: Buffer;
  session: Session | null;
  /** The authenticator verified under the session's C2S key */
  authentic: boolean;
}

export type KeScript = (context: {
  socket: tls.TLSSocket;
  request: KeRecord[];
  /** The records of a correct response */
  standard: () => KeRecord[];
  send: (records: KeRecord[]) => void;
}) => void;

export interface FakeNtsServerOptions {
  host: string;
  pki: TestPki;
  /** Unix ms the server believes it is. Read at every reply. */
  nowMs: () => number;
  validity?: {notBefore: Date; notAfter: Date};
  /** Default ["ntske/1"]. Empty: the server does no ALPN at all. */
  alpn?: string[];
  maxVersion?: tls.SecureVersion;
  cookieBytes?: number;
  /** Cookies per key exchange. Default 8. */
  keCookies?: number;
}

function uint16(value: number): Buffer {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value, 0);
  return out;
}

function shortFormat(seconds: number): number {
  return Math.round(seconds * 65536) >>> 0;
}

export function ntpTimestamp(unixMs: number): Buffer {
  const out = Buffer.alloc(8);
  const seconds = Math.floor(unixMs / 1000);
  out.writeUInt32BE((seconds + NTP_UNIX_EPOCH_OFFSET_S) % 2 ** 32, 0);
  out.writeUInt32BE(Math.floor(((unixMs - seconds * 1000) / 1000) * 2 ** 32) >>> 0, 4);
  return out;
}

export class FakeNtsServer {
  readonly host: string;
  nowMs: () => number;
  /** Replace to misbehave during the key exchange */
  keScript: KeScript | null = null;
  /** What happens to a request datagram. Default: one correct reply on the next tick. */
  onRequest: (request: ParsedRequest, socket: FakeDatagram) => void;
  /** NTPv4 Server / Port Negotiation records to add to the response */
  negotiate: {host?: string; port?: number} = {};
  keExchanges = 0;
  readonly requests: ParsedRequest[] = [];
  readonly datagrams: FakeDatagram[] = [];
  readonly keSockets = new Set<Duplex>();
  private readonly server: tls.Server;
  private readonly sessions = new Map<string, Session>();
  private readonly usedCookies = new Set<string>();
  private readonly cookieBytes: number;
  private readonly keCookies: number;
  /** Cookies seen more than once */
  reusedCookies = 0;

  private constructor(opts: FakeNtsServerOptions) {
    this.host = opts.host;
    this.nowMs = opts.nowMs;
    this.cookieBytes = opts.cookieBytes ?? 100;
    this.keCookies = opts.keCookies ?? 8;
    this.onRequest = (request, socket) => setImmediate(() => socket.deliver(this.reply(request)));
    const {key, cert} = opts.pki.issue(opts.host, opts.validity);
    const alpn = opts.alpn ?? ["ntske/1"];
    this.server = tls.createServer({
      key,
      cert,
      minVersion: opts.maxVersion === undefined ? "TLSv1.3" : "TLSv1.2",
      maxVersion: opts.maxVersion,
      ...(alpn.length > 0 ? {ALPNProtocols: alpn} : {}),
    });
    this.server.on("connection", (socket: Duplex) => {
      this.keSockets.add(socket);
      socket.once("close", () => this.keSockets.delete(socket));
    });
    this.server.on("tlsClientError", () => {});
    this.server.on("secureConnection", (socket) => this.onKeConnection(socket));
  }

  static async start(opts: FakeNtsServerOptions): Promise<FakeNtsServer> {
    const server = new FakeNtsServer(opts);
    await new Promise<void>((resolve) => server.server.listen(0, "127.0.0.1", resolve));
    return server;
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const socket of this.keSockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  newCookie(session: Session): Buffer {
    const cookie = crypto.randomBytes(this.cookieBytes);
    this.sessions.set(cookie.toString("hex"), session);
    return cookie;
  }

  /** Forget every cookie: the next request gets an NTS NAK */
  forgetCookies(): void {
    this.sessions.clear();
  }

  private onKeConnection(socket: tls.TLSSocket): void {
    socket.on("error", () => {});
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      received = Buffer.concat([received, chunk]);
      let decoded: ReturnType<typeof decodeKeRecords>;
      try {
        decoded = decodeKeRecords(received);
      } catch {
        socket.destroy();
        return;
      }
      if (decoded === null) return;
      socket.off("data", onData);
      this.keExchanges++;
      const context = (direction: number): Buffer => Buffer.from([0, 0, 0, 15, direction]);
      const session: Session = {
        c2sKey: socket.exportKeyingMaterial(32, NTS_EXPORTER_LABEL, context(0)),
        s2cKey: socket.exportKeyingMaterial(32, NTS_EXPORTER_LABEL, context(1)),
      };
      const standard = (): KeRecord[] => {
        const records: KeRecord[] = [
          {critical: true, type: KE_NEXT_PROTOCOL, body: uint16(0)},
          {critical: false, type: KE_AEAD_ALGORITHM, body: uint16(15)},
        ];
        if (this.negotiate.host !== undefined) {
          records.push({critical: false, type: 6, body: Buffer.from(this.negotiate.host, "latin1")});
        }
        if (this.negotiate.port !== undefined) {
          records.push({critical: false, type: 7, body: uint16(this.negotiate.port)});
        }
        for (let i = 0; i < this.keCookies; i++) {
          records.push({critical: false, type: KE_NEW_COOKIE, body: this.newCookie(session)});
        }
        records.push({critical: true, type: KE_END_OF_MESSAGE, body: Buffer.alloc(0)});
        return records;
      };
      const send = (records: KeRecord[]): void => {
        socket.end(Buffer.concat(records.map(encodeKeRecord)));
      };
      if (this.keScript !== null) this.keScript({socket, request: decoded.records, standard, send});
      else send(standard());
    };
    socket.on("data", onData);
  }

  /** The server's reading of a request datagram */
  parse(packet: Buffer): ParsedRequest {
    let offset = NTP_HEADER_BYTES;
    let uniqueId: Buffer = Buffer.alloc(0);
    let cookie: Buffer = Buffer.alloc(0);
    let placeholders = 0;
    let session: Session | null = null;
    let authentic = false;
    while (offset + 4 <= packet.length) {
      const type = packet.readUInt16BE(offset);
      const length = packet.readUInt16BE(offset + 2);
      const body = packet.subarray(offset + 4, offset + length);
      if (type === EF_UNIQUE_IDENTIFIER) uniqueId = body;
      if (type === EF_NTS_COOKIE) cookie = body;
      if (type === EF_NTS_COOKIE_PLACEHOLDER) placeholders++;
      if (type === EF_NTS_AUTHENTICATOR) {
        session = this.sessions.get(cookie.toString("hex")) ?? null;
        if (session !== null) {
          const nonceLength = body.readUInt16BE(0);
          const ciphertextLength = body.readUInt16BE(2);
          const ciphertextStart = 4 + ((nonceLength + 3) & ~3);
          try {
            sivDecrypt(
              session.c2sKey,
              packet.subarray(0, offset),
              body.subarray(4, 4 + nonceLength),
              body.subarray(ciphertextStart, ciphertextStart + ciphertextLength)
            );
            authentic = true;
          } catch {
            authentic = false;
          }
        }
      }
      if (length < 4) break;
      offset += length;
    }
    return {packet, uniqueId, cookie, placeholders, transmit: packet.subarray(40, 48), session, authentic};
  }

  /** Called by the transport for every datagram a client sends */
  receive(socket: FakeDatagram, packet: Buffer): void {
    const request = this.parse(packet);
    const id = request.cookie.toString("hex");
    if (this.usedCookies.has(id)) this.reusedCookies++;
    this.usedCookies.add(id);
    this.requests.push(request);
    this.onRequest(request, socket);
  }

  /** A correct reply to `request`, or the NTS NAK a server sends when it cannot use the cookie */
  reply(request: ParsedRequest, opts: ReplyOptions = {}): Buffer {
    if ((request.session === null || !request.authentic) && opts.key === undefined) return this.kiss(request, "NTSN");
    const header = Buffer.alloc(NTP_HEADER_BYTES);
    const stratum = opts.stratum ?? 1;
    header[0] = ((opts.leap ?? 0) << 6) | ((opts.version ?? 4) << 3) | (opts.mode ?? 4);
    header[1] = stratum;
    header.writeInt8(opts.precision ?? -20, 3);
    header.writeUInt32BE(shortFormat(opts.rootDelaySeconds ?? 0.01), 4);
    header.writeUInt32BE(shortFormat(opts.rootDispersionSeconds ?? 0.005), 8);
    header.write((opts.referenceId ?? "TEST").padEnd(4, "\0").slice(0, 4), 12, "latin1");
    header.set(opts.origin ?? request.transmit, 24);
    const transmit = opts.transmit ?? ntpTimestamp(opts.timeMs ?? this.nowMs());
    header.set(transmit, 32);
    header.set(transmit, 40);
    const associatedData = Buffer.concat([
      header,
      encodeExtensionField(EF_UNIQUE_IDENTIFIER, opts.uniqueId ?? request.uniqueId),
    ]);
    if (opts.authenticated === false) return associatedData;
    const session = request.session;
    const key = opts.key ?? session?.s2cKey;
    if (key === undefined) throw new Error("No key to authenticate the reply with");
    const fields: Buffer[] = [];
    const count = opts.cookies ?? request.placeholders + 1;
    for (let i = 0; i < count; i++) {
      const cookie = session === null ? crypto.randomBytes(this.cookieBytes) : this.newCookie(session);
      fields.push(encodeExtensionField(EF_NTS_COOKIE, cookie));
    }
    if (opts.extraPlaintext !== undefined) fields.push(opts.extraPlaintext);
    const nonce = crypto.randomBytes(16);
    const ciphertext = sivEncrypt(key, associatedData, nonce, Buffer.concat(fields));
    const body = Buffer.alloc(4 + 16 + ((ciphertext.length + 3) & ~3));
    body.writeUInt16BE(16, 0);
    body.writeUInt16BE(ciphertext.length, 2);
    body.set(nonce, 4);
    body.set(ciphertext, 20);
    return Buffer.concat([associatedData, encodeExtensionField(EF_NTS_AUTHENTICATOR, body)]);
  }

  /** Kiss-o'-Death. Unauthenticated unless `authenticated` is set. */
  kiss(request: ParsedRequest, code: string, authenticated = false): Buffer {
    return this.reply(request, {
      stratum: 0,
      leap: 3,
      referenceId: code,
      authenticated,
      cookies: 0,
      ...(authenticated ? {} : {key: Buffer.alloc(32)}),
    });
  }
}

/** Routes by host name to fake servers: TCP to their loopback port, datagrams in memory */
export class FakeNetwork implements NtsTransport {
  private readonly servers = new Map<string, FakeNtsServer>();
  readonly dialed: {host: string; port: number}[] = [];
  readonly datagramsDialed: {host: string; port: number}[] = [];
  readonly streams: net.Socket[] = [];
  /** Replace to hold or fail datagram associations */
  beforeDatagram: (host: string, port: number) => Promise<void> = async () => {};

  add(server: FakeNtsServer, ...aliases: string[]): this {
    this.servers.set(server.host, server);
    for (const alias of aliases) this.servers.set(alias, server);
    return this;
  }

  private find(host: string): FakeNtsServer {
    const server = this.servers.get(host);
    if (server === undefined) throw new Error(`No route to ${host}`);
    return server;
  }

  dial(host: string, port: number): Promise<Duplex> {
    this.dialed.push({host, port});
    return new Promise((resolve, reject) => {
      let server: FakeNtsServer;
      try {
        server = this.find(host);
      } catch (e) {
        reject(e);
        return;
      }
      const socket = net.connect({host: "127.0.0.1", port: server.port});
      this.streams.push(socket);
      socket.once("error", reject);
      socket.once("connect", () => resolve(socket));
    });
  }

  async dialDatagram(host: string, port: number): Promise<DatagramSocket> {
    this.datagramsDialed.push({host, port});
    await this.beforeDatagram(host, port);
    const server = this.find(host);
    const socket = new FakeDatagram(host, port, (from, data) => server.receive(from, data));
    server.datagrams.push(socket);
    return socket;
  }
}
