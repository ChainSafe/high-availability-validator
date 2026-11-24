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

// A diagnostic server for testing a new enclave setup. It is not part of the signer.
//
// The probe image runs this instead of the signer. It has no keys and signs nothing, so it can
// be started in an enclave before bundles, key release and the store are set up. An operator
// then uses curl against it to check four things that only real hardware can show:
//
//   GET /        the enclave booted: kernel, CPUs, memory, clock source, /dev/nsm present
//   GET /attest  the enclave can get an attestation document
//   GET /tcp     the enclave can reach a host over TCP through the forwarder, with TLS
//   GET /udp     the enclave can exchange a UDP packet with a time server
//
// The procedure is in enclave/README.md. Plain HTTP, because the probe has no secrets.

const DIAL_TIMEOUT_MS = 10_000;
const NTP_REPLY_TIMEOUT_MS = 5_000;
/** The attestation device accepts at most 1024 bytes for the nonce and for the public key (05a) */
const MAX_HEX_LENGTH = 2048;
const HEX = /^([0-9a-fA-F]{2})*$/;

/** NTP packet layout (RFC 5905 Figure 8): 48-byte header, origin timestamp at byte 24, transmit timestamp at byte 40 */
const NTP_HEADER_BYTES = 48;
const NTP_ORIGIN_OFFSET = 24;
const NTP_TRANSMIT_OFFSET = 40;
/** First byte of a client request: no leap warning, NTP version 4, mode 3 (client) */
const NTP_CLIENT_FIRST_BYTE = 0x23;
const NTP_MODE_SERVER = 4;
/** NTP counts seconds from 1900, Unix from 1970: 25,567 days apart */
const NTP_UNIX_OFFSET_S = 25_567 * 86_400;

export interface ProbeOptions {
  platform: TeePlatform;
  logger: Logger;
}

/** The probe's HTTP server. It does not listen itself: the caller passes it connections (`serve`). */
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

/** `GET /`: facts about the machine the probe is running on */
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
    // The enclave's own clock. Compare it with the parent's to see how far off it is.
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

/** `GET /attest`: asks for an attestation document and returns it as base64, without checking it */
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

/** `GET /tcp`: connects to `host:port` through the forwarder and, unless `tls=0`, does a TLS handshake */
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
    // `rejectUnauthorized: false` so that a certificate problem is reported in the reply instead
    // of failing the request. Safe here: no data is sent over this connection.
    // The server name extension must not carry an IP address (RFC 6066), so it is left out for
    // one. `host` is still passed: it is what the certificate is checked against.
    const servername = net.isIP(host) === 0 ? host : undefined;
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
      // "CERT_NOT_YET_VALID" or "CERT_HAS_EXPIRED" usually means the enclave's clock is wrong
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
 * `GET /udp`: sends one NTP request (RFC 5905) to `host:port` and reports the reply. This shows
 * that UDP works through the forwarder and roughly how far the enclave's clock is from the
 * server's. The reply is not authenticated, so the signer never takes its time this way (08).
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
    // A server copies this field into its reply. A random value shows the reply answers this request.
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
    // NTP's 32-bit seconds wrap in 2036. Not handled: this is a diagnostic.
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
      // Positive: the enclave's clock is behind the server's. Accurate to about the round trip time.
      serverMinusEnclaveMs: serverTimeMs - enclaveTimeMs,
    };
  } catch (e) {
    return {ok: false, stage: "exchange", error: (e as Error).message};
  } finally {
    socket.close();
  }
}
