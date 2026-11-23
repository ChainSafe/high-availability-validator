import net from "node:net";
import type {Duplex} from "node:stream";
import tls from "node:tls";
import {AEAD_AES_SIV_CMAC_256, SIV_KEY_BYTES} from "./aead.js";
import {
  MAX_KE_RESPONSE_BYTES,
  NTP_PORT,
  NTS_EXPORTER_LABEL,
  NTS_KE_ALPN,
  NTS_NEXT_PROTOCOL_NTPV4,
  NtsKeError,
  decodeKeRecords,
  encodeKeRequest,
  parseKeResponse,
} from "./records.js";
import {NtsTransport} from "./transport.js";

/**
 * How the NTS-KE server's certificate is verified. Verification cannot be turned off. The
 * validity period is checked against this process's system time, which a TEE's host may have
 * set (RFC 8915 8.5): the time source also requires every server timestamp to lie inside the
 * certificate's validity period.
 */
export interface NtsTlsOptions {
  /** Trusted CA certificates, PEM. Default: the Node.js root store. */
  ca?: string | Buffer | readonly (string | Buffer)[];
}

/** What one NTS-KE run establishes (RFC 8915 section 4 and 5.1) */
export interface NtsAssociation {
  /** Client-to-server AEAD key */
  c2sKey: Buffer;
  /** Server-to-client AEAD key */
  s2cKey: Buffer;
  /** Unused cookies, oldest first */
  cookies: Buffer[];
  ntpHost: string;
  ntpPort: number;
  /** Validity period of the certificate that authenticated the key exchange, Unix ms */
  certificateNotBeforeMs: number;
  certificateNotAfterMs: number;
}

export interface NtsKeyExchangeOptions {
  /** NTS-KE server name: the name its certificate must carry */
  host: string;
  port: number;
  transport: NtsTransport;
  tls?: NtsTlsOptions;
  timeoutMs: number;
}

/** RFC 8915 5.1: Protocol ID of NTPv4, the AEAD's Numeric Identifier, then 0x00 (C2S) or 0x01 (S2C) */
function exporterContext(direction: 0 | 1): Buffer {
  const context = Buffer.alloc(5);
  context.writeUInt16BE(NTS_NEXT_PROTOCOL_NTPV4, 0);
  context.writeUInt16BE(AEAD_AES_SIV_CMAC_256, 2);
  context[4] = direction;
  return context;
}

/**
 * One NTS-KE run (RFC 8915 section 4): TLS 1.3 with ALPN "ntske/1" over a stream from the
 * transport, one request, one response, keys from the TLS exporter. Rejects on abort, on
 * timeout and on anything the RFC calls an error, and leaves no socket or timer behind.
 */
export async function ntsKeyExchange(opts: NtsKeyExchangeOptions, signal: AbortSignal): Promise<NtsAssociation> {
  signal.throwIfAborted();
  let raw: Duplex | undefined;
  let finished = false;
  let secure: tls.TLSSocket | undefined;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  // Rejects on abort or timeout. Everything below races against it.
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new NtsKeError("NTS-KE aborted"));
    signal.addEventListener("abort", onAbort, {once: true});
    timer = setTimeout(
      () => reject(new NtsKeError(`NTS-KE did not finish within ${opts.timeoutMs} ms`)),
      opts.timeoutMs
    );
  });
  // The loser of a race must not become an unhandled rejection
  stopped.catch(() => {});

  try {
    const dialing = opts.transport.dial(opts.host, opts.port);
    // The transport cannot be cancelled: a dial that completes after this function has
    // finished still hands over a stream, which nobody else would close
    dialing.then(
      (dialed) => {
        // Errors after the exchange has settled must not crash the process
        dialed.on("error", () => {});
        if (finished) dialed.destroy();
        else raw = dialed;
      },
      () => {}
    );
    const stream = await Promise.race([dialing, stopped]);

    const socket = tls.connect({
      socket: stream,
      // The name the certificate is checked against (RFC 8915 section 3: RFC 6125 DNS-ID)
      host: opts.host,
      // SNI carries DNS names only
      servername: net.isIP(opts.host) === 0 ? opts.host : undefined,
      ALPNProtocols: [NTS_KE_ALPN],
      // "Implementations MUST NOT negotiate TLS versions earlier than 1.3" (RFC 8915 section 3)
      minVersion: "TLSv1.3",
      ca: opts.tls?.ca as string | Buffer | (string | Buffer)[] | undefined,
      rejectUnauthorized: true,
    });
    secure = socket;
    const failed = new Promise<never>((_resolve, reject) => {
      socket.once("error", reject);
      socket.once("close", () => reject(new NtsKeError("NTS-KE server closed the connection")));
    });
    failed.catch(() => {});
    socket.on("error", () => {});

    await Promise.race([new Promise<void>((resolve) => socket.once("secureConnect", resolve)), failed, stopped]);
    if (!socket.authorized) throw new NtsKeError("NTS-KE server certificate was not verified");
    if (socket.getProtocol() !== "TLSv1.3") throw new NtsKeError("NTS-KE did not negotiate TLS 1.3");
    // Without this the keys would be bound to some other protocol on the same server
    if (socket.alpnProtocol !== NTS_KE_ALPN) throw new NtsKeError(`NTS-KE server did not accept ALPN ${NTS_KE_ALPN}`);
    const certificate = socket.getPeerX509Certificate();
    if (certificate === undefined) throw new NtsKeError("NTS-KE server presented no certificate");
    const certificateNotBeforeMs = certificate.validFromDate.getTime();
    const certificateNotAfterMs = certificate.validToDate.getTime();
    if (!Number.isFinite(certificateNotBeforeMs) || !Number.isFinite(certificateNotAfterMs)) {
      throw new NtsKeError("NTS-KE server certificate has no readable validity period");
    }

    const response = new Promise<ReturnType<typeof parseKeResponse>>((resolve, reject) => {
      let received = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        try {
          if (received.length + chunk.length > MAX_KE_RESPONSE_BYTES) {
            throw new NtsKeError(`NTS-KE response exceeds ${MAX_KE_RESPONSE_BYTES} bytes`);
          }
          received = Buffer.concat([received, chunk]);
          const decoded = decodeKeRecords(received);
          if (decoded === null) return;
          // The server sends "a single response": nothing may follow End of Message
          if (decoded.bytesUsed !== received.length) throw new NtsKeError("Data after End of Message");
          socket.off("data", onData);
          resolve(parseKeResponse(decoded.records));
        } catch (e) {
          socket.off("data", onData);
          reject(e);
        }
      };
      socket.on("data", onData);
      socket.once("end", () =>
        reject(new NtsKeError(`NTS-KE response ended before End of Message, after ${received.length} bytes`))
      );
    });
    response.catch(() => {});
    socket.write(encodeKeRequest());
    const parsed = await Promise.race([response, failed, stopped]);

    const c2sKey = socket.exportKeyingMaterial(SIV_KEY_BYTES, NTS_EXPORTER_LABEL, exporterContext(0));
    const s2cKey = socket.exportKeyingMaterial(SIV_KEY_BYTES, NTS_EXPORTER_LABEL, exporterContext(1));
    if (c2sKey.length !== SIV_KEY_BYTES || s2cKey.length !== SIV_KEY_BYTES) {
      throw new NtsKeError("TLS exporter returned keys of the wrong length");
    }

    // "the client and server SHALL send TLS close_notify alerts" (RFC 8915 section 4)
    await Promise.race([new Promise<void>((resolve) => socket.end(resolve)), failed.catch(() => {}), stopped]);
    return {
      c2sKey,
      s2cKey,
      cookies: parsed.cookies,
      // No server record: "the same IP address as the NTS-KE server" (RFC 8915 4.1.7). The
      // transport gets the same name; `NodeNtsTransport` keeps the address it connected to.
      ntpHost: parsed.ntpHost ?? opts.host.toLowerCase(),
      ntpPort: parsed.ntpPort ?? NTP_PORT,
      certificateNotBeforeMs,
      certificateNotAfterMs,
    };
  } catch (e) {
    if (e instanceof NtsKeError) throw e;
    // TLS and socket errors: a certificate that does not verify ends up here
    throw new NtsKeError(`NTS-KE failed: ${(e as Error).message}`);
  } finally {
    finished = true;
    clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    secure?.destroy();
    raw?.destroy();
  }
}
