import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import type {Duplex} from "node:stream";
import tls from "node:tls";
import {Logger} from "@lodestar/utils";
import {DatagramSocket, TeePlatform} from "../platform/interface.js";
import {withTimeout} from "../util/timeout.js";
import {getVersion} from "../util/version.js";

// What the probe image serves instead of a signer (05a "Hardware probe"). It exists to answer,
// on real hardware, the questions a test on another machine cannot: does the channel work, what
// does the attestation document say, what can the enclave reach, what clock does it have.
// It holds no secret and signs nothing. Plain HTTP: there is nothing to protect.

const DIAL_TIMEOUT_MS = 10_000;
const NTP_REPLY_TIMEOUT_MS = 5_000;
/** NSM takes at most 1024 bytes of each (05a) */
const MAX_HEX_LENGTH = 2048;
const HEX = /^([0-9a-fA-F]{2})*$/;

/** RFC 5905 Figure 8: the header is 48 bytes; origin timestamp at 24, transmit timestamp at 40 */
const NTP_HEADER_BYTES = 48;
const NTP_ORIGIN_OFFSET = 24;
const NTP_TRANSMIT_OFFSET = 40;
/** LI 0, version 4, mode 3 (client) */
const NTP_CLIENT_FIRST_BYTE = 0x23;
const NTP_MODE_SERVER = 4;
/** Seconds from the NTP prime epoch, 1 January 1900, to the Unix epoch: 25,567 days */
const NTP_UNIX_OFFSET_S = 25_567 * 86_400;

export interface ProbeOptions {
  platform: TeePlatform;
  logger: Logger;
}

/** An HTTP server that never listens: feed it connections with `serve` */
export function createProbeServer(opts: ProbeOptions): http.Server {
  return http.createServer((req, res) => {
    void handle(opts, req).then(
      ({status, body}) => {
        res.writeHead(status, {"content-type": "application/json"});
        res.end(`${JSON.stringify(body, null, 2)}\n`);
      },
      (e: Error) => {
        opts.logger.error("Probe request failed", {url: req.url ?? ""}, e);
        res.writeHead(500, {"content-type": "application/json"});
        res.end(`${JSON.stringify({ok: false, error: e.message})}\n`);
      }
    );
  });
}

interface Reply {
  status: number;
  body: unknown;
}

async function handle(opts: ProbeOptions, req: http.IncomingMessage): Promise<Reply> {
  if (req.method !== "GET") return {status: 405, body: {ok: false, error: "GET only"}};
  const url = new URL(req.url ?? "/", "http://probe");
  const {platform} = opts;
  try {
    switch (url.pathname) {
      case "/":
        return {status: 200, body: info(platform)};
      case "/attest":
        return {status: 200, body: await attest(platform, url.searchParams)};
      case "/tcp":
        return {status: 200, body: await probeTcp(platform, target(url.searchParams), url.searchParams.get("tls"))};
      case "/udp":
        return {status: 200, body: await probeNtp(platform, target(url.searchParams))};
      default:
        return {status: 404, body: {ok: false, error: "Paths: /, /attest, /tcp, /udp"}};
    }
  } catch (e) {
    if (e instanceof BadRequest) return {status: 400, body: {ok: false, error: e.message}};
    throw e;
  }
}

class BadRequest extends Error {}

function target(params: URLSearchParams): {host: string; port: number} {
  const host = params.get("host");
  const port = Number(params.get("port"));
  if (host === null || host === "") throw new BadRequest("host is required");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BadRequest("port must be 1 to 65535");
  return {host, port};
}

function hexParam(params: URLSearchParams, name: string): Uint8Array | undefined {
  const value = params.get(name);
  if (value === null) return undefined;
  if (value.length > MAX_HEX_LENGTH || !HEX.test(value)) throw new BadRequest(`${name} must be hex`);
  return Buffer.from(value, "hex");
}

/** What the enclave is: kernel, clock source, entropy source, runtime */
function info(platform: TeePlatform): unknown {
  return {
    probe: true,
    version: getVersion(),
    tee: platform.name,
    node: process.version,
    arch: process.arch,
    kernel: os.release(),
    kernelVersion: os.version(),
    cpus: os.availableParallelism(),
    memoryMib: Math.round(os.totalmem() / (1024 * 1024)),
    uptimeS: os.uptime(),
    // Unqualified: this is the clock 08 does not trust. Compare it with the parent's.
    timeMs: Date.now(),
    clocksource: {
      current: readText("/sys/devices/system/clocksource/clocksource0/current_clocksource"),
      available: readText("/sys/devices/system/clocksource/clocksource0/available_clocksource"),
    },
    hwrng: {
      current: readText("/sys/class/misc/hw_random/rng_current"),
      available: readText("/sys/class/misc/hw_random/rng_available"),
    },
    nsmDevice: fs.existsSync("/dev/nsm"),
    cmdline: readText("/proc/cmdline"),
  };
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

/** The attestation document, unverified and unparsed: the caller checks it outside */
async function attest(platform: TeePlatform, params: URLSearchParams): Promise<unknown> {
  const nonce = hexParam(params, "nonce");
  const publicKey = hexParam(params, "publicKey");
  try {
    const started = performance.now();
    const evidence = await platform.attest({nonce, publicKey});
    return {
      ok: true,
      format: evidence.format,
      bytes: evidence.data.length,
      ms: Math.round(performance.now() - started),
      document: Buffer.from(evidence.data).toString("base64"),
    };
  } catch (e) {
    return {ok: false, error: (e as Error).message};
  }
}

/** Dial through the platform and, unless `tls=0`, do a TLS handshake that ends here */
async function probeTcp(
  platform: TeePlatform,
  {host, port}: {host: string; port: number},
  tlsParam: string | null
): Promise<unknown> {
  const started = performance.now();
  let stream: Duplex;
  try {
    stream = await withTimeout(platform.dial(host, port), DIAL_TIMEOUT_MS, (late) => late.destroy());
  } catch (e) {
    return {ok: false, stage: "dial", error: (e as Error).message};
  }
  const dialMs = Math.round(performance.now() - started);
  if (tlsParam === "0") {
    stream.destroy();
    return {ok: true, dialMs};
  }
  try {
    // Reports a failed verification instead of hiding it: nothing is sent on this connection
    // Node: "Setting the TLS ServerName to an IP address is not permitted by RFC 6066"
    const servername = net.isIP(host) === 0 ? host : undefined;
    // `host` also selects the certificate identity when SNI is omitted for an IP literal.
    const socket = tls.connect({socket: stream, host, servername, rejectUnauthorized: false});
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        socket.once("secureConnect", resolve);
        socket.once("error", reject);
      }),
      DIAL_TIMEOUT_MS,
      () => {}
    );
    const certificate = socket.getPeerCertificate();
    return {
      ok: socket.authorized,
      dialMs,
      handshakeMs: Math.round(performance.now() - started) - dialMs,
      protocol: socket.getProtocol(),
      // "CERT_NOT_YET_VALID" or "CERT_HAS_EXPIRED" here means the enclave's clock is wrong
      verified: socket.authorized,
      verificationError: socket.authorized ? null : String(socket.authorizationError),
      certificate: {
        subject: certificate.subject?.CN ?? null,
        issuer: certificate.issuer?.CN ?? null,
        validFrom: certificate.valid_from ?? null,
        validTo: certificate.valid_to ?? null,
      },
    };
  } catch (e) {
    return {ok: false, stage: "tls", dialMs, error: (e as Error).message};
  } finally {
    stream.destroy();
  }
}

/**
 * One plain NTP exchange (RFC 5905). Unauthenticated: it shows that datagrams get out and back
 * and roughly what the enclave's clock says. It is not a time source (08).
 */
async function probeNtp(platform: TeePlatform, {host, port}: {host: string; port: number}): Promise<unknown> {
  let socket: DatagramSocket;
  try {
    socket = await withTimeout(platform.dialDatagram(host, port), DIAL_TIMEOUT_MS, (late) => late.close());
  } catch (e) {
    return {ok: false, stage: "dial", error: (e as Error).message};
  }
  try {
    const request = Buffer.alloc(NTP_HEADER_BYTES);
    request[0] = NTP_CLIENT_FIRST_BYTE;
    // Random, not the time: the reply must repeat it, which ties the reply to this request
    const nonce = crypto.randomBytes(8);
    nonce.copy(request, NTP_TRANSMIT_OFFSET);

    const sent = performance.now();
    const reply = await withTimeout(
      new Promise<Buffer>((resolve, reject) => {
        socket.onMessage = (data) => resolve(Buffer.from(data));
        socket.onClose = (error) => reject(error ?? new Error("association closed"));
        socket.send(request);
      }),
      NTP_REPLY_TIMEOUT_MS,
      () => {}
    );
    const roundTripMs = performance.now() - sent;
    const enclaveTimeMs = Date.now();
    if (reply.length < NTP_HEADER_BYTES) return {ok: false, stage: "reply", error: `${reply.length} bytes`};
    const seconds = reply.readUInt32BE(NTP_TRANSMIT_OFFSET);
    const fraction = reply.readUInt32BE(NTP_TRANSMIT_OFFSET + 4);
    // Era 0 only (until 2036): enough for a diagnostic
    const serverTimeMs = Math.round((seconds - NTP_UNIX_OFFSET_S) * 1000 + (fraction / 2 ** 32) * 1000);
    return {
      ok: true,
      authenticated: false,
      roundTripMs: Math.round(roundTripMs),
      bytes: reply.length,
      mode: reply[0] & 0x7,
      isServerReply: (reply[0] & 0x7) === NTP_MODE_SERVER,
      stratum: reply[1],
      originMatches: reply.subarray(NTP_ORIGIN_OFFSET, NTP_ORIGIN_OFFSET + 8).equals(nonce),
      serverTimeMs,
      enclaveTimeMs,
      // Positive: the enclave's clock is behind the server's. Uncertain by the round trip.
      serverMinusEnclaveMs: serverTimeMs - enclaveTimeMs,
    };
  } catch (e) {
    return {ok: false, stage: "exchange", error: (e as Error).message};
  } finally {
    socket.close();
  }
}
