import crypto from "node:crypto";
import {ClockUnavailableError} from "../errors.js";
import {isValidTimeMs, timeSampleFromExchange} from "../interval.js";
import {MonotonicNowMs, TimeSample, TimeSource} from "../types.js";
import {assertAesSivCmac256} from "./aead.js";
import {NtsAssociation, NtsTlsOptions, ntsKeyExchange} from "./keyExchange.js";
import {
  NONCE_BYTES,
  NtpServerHeader,
  NtsReply,
  UNIQUE_IDENTIFIER_BYTES,
  buildNtsRequest,
  maxPlaceholders,
  ntpTimestampToUnixMs,
  parseNtsReply,
} from "./packet.js";
import {MAX_COOKIES, NTP_PORT, NTS_KE_PORT} from "./records.js";
import {DatagramSocket, NtsTransport} from "./transport.js";

/** A date this code cannot run before. Chooses the NTP era of a timestamp; never used as time. */
export const NTS_ERA_PIVOT_UNIX_MS = Date.UTC(2026, 0, 1);

/** RFC 5905 Figure 6: MINPOLL 4, "minimum poll exponent (16 s)" */
const DEFAULT_MIN_POLL_INTERVAL_MS = 16_000;
/** RFC 5905 Figure 6: MAXPOLL 17, "maximum poll exponent (36 h)" */
const DEFAULT_MAX_POLL_INTERVAL_MS = 2 ** 17 * 1000;
const DEFAULT_RETRY_INTERVAL_MS = 2_000;
/** Inside QuorumClock's 2000 ms adapter deadline */
const DEFAULT_EXCHANGE_TIMEOUT_MS = 1_800;
const DEFAULT_KEY_EXCHANGE_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_SERVER_ERROR_MS = 250;
/** RFC 8915 4.2: "an initial and minimum retry interval of 10 seconds, a maximum retry interval of 5 days, and a base of 1.5" */
const KE_RETRY_MIN_MS = 10_000;
const KE_RETRY_MAX_MS = 432_000_000;
const KE_RETRY_BASE = 1.5;
const HOST = /^[A-Za-z0-9._:-]{1,253}$/;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface NtsTimeSourceOptions {
  /** The operator's administrative identity: one per failure domain, never taken from the network */
  operatorId: string;
  /** NTS-KE server name. Its certificate must carry this name. */
  host: string;
  /** NTS-KE port. Default 4460. */
  port?: number;
  transport: NtsTransport;
  /** The same counter and epoch as the `QuorumClock` this source feeds */
  monotonicNowMs: MonotonicNowMs;
  /** The same rate bound as the `QuorumClock` */
  maxDriftPpm: number;
  tls?: NtsTlsOptions;
  /**
   * NTP servers the key exchange may hand this client to, as `host:port`. Anything else the
   * NTS-KE server names is refused. `*:port` allows any server the operator names on that
   * port: some operators name a different address at every key exchange. Default: the NTS-KE
   * host on port 123.
   */
  allowedNtpServers?: readonly string[];
  /** Server timestamps are placed in the 2^32 seconds from here. Default `NTS_ERA_PIVOT_UNIX_MS`. */
  eraPivotUnixMs?: number;
  /** A reply whose own error bound (root delay / 2 + root dispersion + precision) is larger is refused. Default 250 ms. */
  maxServerErrorMs?: number;
  /**
   * Added to every reply's error bound: what the operator's time scale may differ from UTC by
   * (a leap smear, for example). Default 0: the operator serves UTC.
   */
  additionalServerErrorMs?: number;
  /** Shortest time between requests after an answered one. Raise it to the operator's policy. Default 16 s. */
  minPollIntervalMs?: number;
  /** Ceiling of the interval a RATE kiss code can force. Default 2^17 s. */
  maxPollIntervalMs?: number;
  /** Time before the first repeat of an unanswered request; doubles per repeat up to the poll interval. Default 2 s. */
  retryIntervalMs?: number;
  /** Datagram association and reply, together. Default 1800 ms. */
  exchangeTimeoutMs?: number;
  /** One NTS-KE run. Default 15 s. */
  keyExchangeTimeoutMs?: number;
}

export interface NtsTimeSourceStatus {
  operatorId: string;
  state: "idle" | "establishing" | "associated" | "denied" | "closed";
  /** Negotiated `host:port`, while associated */
  ntpServer: string | null;
  unusedCookies: number;
  /** Grows when the operator answers with a RATE kiss code */
  pollIntervalMs: number;
  /** Requests since the last authentic reply */
  unansweredRequests: number;
  /** Age of the newest authentic sample on the injected counter */
  lastSampleAgeMs: number | null;
  /** The last authentic reply announced a leap second (RFC 5905 Figure 9). Not acted on here. */
  leapSecondAnnounced: boolean;
  lastError: string | null;
}

/** The request got no authentic answer: the last good sample, if any, is still the best one */
class Unanswered extends Error {}

/**
 * One operator's time over NTS (RFC 8915), as a `TimeSource` for `QuorumClock`.
 *
 * `establish()` runs the key exchange and belongs before `clock.start()`: it takes seconds, and
 * `sample()` has a deadline of two. `sample()` does one authenticated NTP exchange, or returns
 * the last one unchanged while the operator's poll interval forbids another. When cookies run
 * out or the operator disowns them, `sample()` fails at once and a key exchange starts in the
 * background, no more often than RFC 8915 4.2 allows.
 *
 * Every byte comes through an untrusted transport. A sample exists only for a reply that echoes
 * this request's unique identifier and random transmit timestamp and is authentic under the
 * key the TLS session exported. Its interval covers the server's stated error and the whole
 * round trip, so a delayed reply widens it and never shifts it.
 */
export class NtsTimeSource implements TimeSource {
  readonly operatorId: string;
  private readonly host: string;
  private readonly port: number;
  private readonly transport: NtsTransport;
  private readonly monotonicNowMs: MonotonicNowMs;
  private readonly maxDriftPpm: number;
  private readonly tls: NtsTlsOptions | undefined;
  private readonly allowedNtpServers: ReadonlySet<string>;
  private readonly eraPivotUnixMs: number;
  private readonly maxServerErrorMs: number;
  private readonly additionalServerErrorMs: number;
  private readonly maxPollIntervalMs: number;
  private readonly retryIntervalMs: number;
  private readonly exchangeTimeoutMs: number;
  private readonly keyExchangeTimeoutMs: number;

  private association: NtsAssociation | null = null;
  private keyExchange: Promise<void> | null = null;
  private keyExchangeController: AbortController | null = null;
  /** NTS-KE runs since an association last produced an authentic NTP reply */
  private keyExchangeAttempts = 0;
  private nextKeyExchangeMs = 0;
  private exchangeController: AbortController | null = null;
  private pollIntervalMs: number;
  private nextRequestMs = 0;
  private unanswered = 0;
  /** An NTS NAK was seen: one more poll, then a new key exchange (RFC 8915 5.7) */
  private nakPending = false;
  private cached: TimeSample | null = null;
  private cachedUntilMs = 0;
  private leapSecondAnnounced = false;
  private denied: string | null = null;
  private lastError: string | null = null;
  private closed = false;

  constructor(opts: NtsTimeSourceOptions) {
    this.operatorId = opts.operatorId;
    this.host = opts.host;
    this.port = opts.port ?? NTS_KE_PORT;
    this.transport = opts.transport;
    this.monotonicNowMs = opts.monotonicNowMs;
    this.maxDriftPpm = opts.maxDriftPpm;
    this.tls = opts.tls;
    this.eraPivotUnixMs = opts.eraPivotUnixMs ?? NTS_ERA_PIVOT_UNIX_MS;
    this.maxServerErrorMs = opts.maxServerErrorMs ?? DEFAULT_MAX_SERVER_ERROR_MS;
    this.additionalServerErrorMs = opts.additionalServerErrorMs ?? 0;
    this.pollIntervalMs = opts.minPollIntervalMs ?? DEFAULT_MIN_POLL_INTERVAL_MS;
    this.maxPollIntervalMs = opts.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS;
    this.retryIntervalMs = opts.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.exchangeTimeoutMs = opts.exchangeTimeoutMs ?? DEFAULT_EXCHANGE_TIMEOUT_MS;
    this.keyExchangeTimeoutMs = opts.keyExchangeTimeoutMs ?? DEFAULT_KEY_EXCHANGE_TIMEOUT_MS;
    const allowed = opts.allowedNtpServers ?? [`${this.host}:${NTP_PORT}`];
    this.allowedNtpServers = new Set(allowed.map((server) => server.toLowerCase()));

    if (typeof this.operatorId !== "string" || this.operatorId.trim() === "") {
      throw new Error("NTS time source needs an operator ID");
    }
    if (typeof this.host !== "string" || !HOST.test(this.host)) throw new Error("Invalid NTS-KE host");
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) throw new Error("Invalid NTS-KE port");
    if (!Number.isFinite(this.maxDriftPpm) || this.maxDriftPpm < 0 || this.maxDriftPpm >= 1_000_000) {
      throw new Error("maxDriftPpm must be finite and in [0, 1000000)");
    }
    if (this.allowedNtpServers.size === 0 || this.allowedNtpServers.size > 16) {
      throw new Error("allowedNtpServers needs between 1 and 16 entries");
    }
    for (const server of this.allowedNtpServers) {
      const separator = server.lastIndexOf(":");
      const port = Number(server.slice(separator + 1));
      const host = server.slice(0, separator);
      if (separator < 1 || (host !== "*" && !HOST.test(host)) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid allowedNtpServers entry: ${JSON.stringify(server)}`);
      }
    }
    if (!isValidTimeMs(this.eraPivotUnixMs)) throw new Error("Invalid eraPivotUnixMs");
    if (!Number.isFinite(this.additionalServerErrorMs) || this.additionalServerErrorMs < 0) {
      throw new Error("additionalServerErrorMs must be finite and not negative");
    }
    for (const value of [
      this.maxServerErrorMs,
      this.pollIntervalMs,
      this.maxPollIntervalMs,
      this.retryIntervalMs,
      this.exchangeTimeoutMs,
      this.keyExchangeTimeoutMs,
    ]) {
      if (!Number.isFinite(value) || value <= 0) throw new Error("NTS time source limits must be finite and positive");
    }
    if (
      this.pollIntervalMs > this.maxPollIntervalMs ||
      this.exchangeTimeoutMs > MAX_TIMER_MS ||
      this.keyExchangeTimeoutMs > MAX_TIMER_MS
    ) {
      throw new Error("Invalid NTS polling or timeout limits");
    }
    // Before any key exists: this runtime's AES-SIV must be the one of RFC 5297
    assertAesSivCmac256();
  }

  /**
   * Runs NTS-KE unless unused cookies are already held. Call it before starting the clock.
   * Concurrent calls share one run. Rejects while RFC 8915 4.2 forbids a retry.
   */
  establish(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(this.unavailable("NTS time source is closed"));
    if (this.denied !== null) return Promise.reject(this.unavailable(this.denied));
    if (this.association !== null && this.association.cookies.length > 0) return Promise.resolve();
    if (this.keyExchange !== null) return this.keyExchange;
    try {
      const waitMs = this.nextKeyExchangeMs - this.readCounter();
      if (waitMs > 0) throw this.unavailable(`NTS-KE may not be retried for another ${Math.ceil(waitMs)} ms`);
    } catch (e) {
      return Promise.reject(e);
    }
    return this.startKeyExchange(signal);
  }

  async sample(signal: AbortSignal): Promise<TimeSample> {
    if (this.closed) throw this.unavailable("NTS time source is closed");
    if (this.denied !== null) throw this.unavailable(this.denied);
    if (signal.aborted) throw this.unavailable("NTS exchange aborted");
    const now = this.readCounter();
    // The operator's poll interval: the answered exchange is still the newest allowed one.
    // A copy with its original instant: reading the cache does not make the sample fresh.
    if (this.cached !== null && now < this.cachedUntilMs) return {...this.cached};
    if (this.exchangeController !== null) throw this.unavailable("Previous NTS exchange is still pending");
    try {
      if (now < this.nextRequestMs) throw new Unanswered("NTS polling limit: no request may be sent yet");
      const association = this.association;
      if (association === null || association.cookies.length === 0) {
        // Never inside the sample deadline, never faster than RFC 8915 4.2
        if (this.keyExchange === null && now >= this.nextKeyExchangeMs) void this.startKeyExchange().catch(() => {});
        throw new Unanswered("No NTS association: key exchange required");
      }
      const sample = await this.exchange(association, signal);
      this.lastError = null;
      return {...sample};
    } catch (e) {
      const message = e instanceof Error ? e.message : "NTS exchange failed";
      this.lastError = message;
      if (e instanceof Unanswered) {
        // Still an authentic observation; the clock ages it and drops it at its own limit
        if (this.cached !== null) return {...this.cached};
      } else {
        // The operator answered with something this client must not use
        this.cached = null;
      }
      throw e instanceof ClockUnavailableError ? e : this.unavailable(message);
    }
  }

  /** Never performs I/O */
  status(): NtsTimeSourceStatus {
    let lastSampleAgeMs: number | null = null;
    try {
      if (this.cached !== null) lastSampleAgeMs = this.readCounter() - this.cached.monotonicMs;
    } catch {
      // Status stays readable when the counter is not
    }
    return {
      operatorId: this.operatorId,
      state: this.closed
        ? "closed"
        : this.denied !== null
          ? "denied"
          : this.association !== null
            ? "associated"
            : this.keyExchange !== null
              ? "establishing"
              : "idle",
      ntpServer: this.association === null ? null : `${this.association.ntpHost}:${this.association.ntpPort}`,
      unusedCookies: this.association?.cookies.length ?? 0,
      pollIntervalMs: this.pollIntervalMs,
      unansweredRequests: this.unanswered,
      lastSampleAgeMs,
      leapSecondAnnounced: this.leapSecondAnnounced,
      lastError: this.lastError,
    };
  }

  /** Aborts the key exchange and any exchange in flight, and forgets the keys. Terminal. */
  close(): void {
    this.closed = true;
    this.cached = null;
    this.keyExchangeController?.abort();
    this.exchangeController?.abort();
    this.dropAssociation();
  }

  private startKeyExchange(external?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    if (external?.aborted) controller.abort();
    else external?.addEventListener("abort", onExternalAbort, {once: true});
    this.keyExchangeController = controller;
    this.keyExchangeAttempts++;
    // t = min(10 * 1.5^(n-1), 432000) seconds before the nth retry (RFC 8915 4.2)
    const retryMs = Math.min(
      KE_RETRY_MIN_MS * KE_RETRY_BASE ** Math.min(this.keyExchangeAttempts - 1, 64),
      KE_RETRY_MAX_MS
    );
    try {
      this.nextKeyExchangeMs = this.readCounter() + retryMs;
    } catch (e) {
      external?.removeEventListener("abort", onExternalAbort);
      this.keyExchangeController = null;
      return Promise.reject(e);
    }
    const running = ntsKeyExchange(
      {
        host: this.host,
        port: this.port,
        transport: this.transport,
        tls: this.tls,
        timeoutMs: this.keyExchangeTimeoutMs,
      },
      controller.signal
    )
      .then((association) => {
        const server = `${association.ntpHost}:${association.ntpPort}`;
        const allowed = this.allowedNtpServers.has(server) || this.allowedNtpServers.has(`*:${association.ntpPort}`);
        if (this.closed || !allowed) {
          association.c2sKey.fill(0);
          association.s2cKey.fill(0);
          if (this.closed) throw new Error("NTS time source is closed");
          // Authentic, from the NTS-KE server: safe to name
          throw new Error(`NTS-KE server names an NTP server outside the allowed list: ${server}`);
        }
        // "the client MUST discard all old cookies and parameters and use the new ones" (RFC 8915 5.7)
        this.dropAssociation();
        this.association = association;
        this.nakPending = false;
        this.lastError = null;
      })
      .catch((e: unknown) => {
        this.lastError = e instanceof Error ? e.message : "NTS-KE failed";
        throw this.unavailable(this.lastError);
      })
      .finally(() => {
        external?.removeEventListener("abort", onExternalAbort);
        if (this.keyExchangeController === controller) this.keyExchangeController = null;
        if (this.keyExchange === running) this.keyExchange = null;
      });
    this.keyExchange = running;
    return running;
  }

  /** One request, one authentic reply. Throws `Unanswered` when no authentic reply came. */
  private async exchange(association: NtsAssociation, signal: AbortSignal): Promise<TimeSample> {
    // Taken out before it is sent: a cookie never goes out twice (RFC 8915 5.7)
    const cookie = association.cookies.shift() as Buffer;
    // "if the client includes N placeholders and the server sends back N+1 cookies, the number of
    // unused cookies stored by the client will come to eight" (RFC 8915 5.7)
    const placeholders = Math.min(MAX_COOKIES - 1 - association.cookies.length, maxPlaceholders(cookie.length));
    const uniqueId = crypto.randomBytes(UNIQUE_IDENTIFIER_BYTES);
    const transmitTimestamp = crypto.randomBytes(8);
    const request = buildNtsRequest({
      c2sKey: association.c2sKey,
      cookie,
      placeholders,
      uniqueId,
      transmitTimestamp,
      nonce: crypto.randomBytes(NONCE_BYTES),
    });

    const controller = new AbortController();
    this.exchangeController = controller;
    const onAbort = (): void => controller.abort();
    signal.addEventListener("abort", onAbort, {once: true});
    let socket: DatagramSocket | undefined;
    let finished = false;
    let timedOut = false;
    let unauthenticatedKiss: string | null = null;
    let nakWasPending = false;
    let sent = false;
    let sentMs = 0;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.exchangeTimeoutMs);
    const stopped = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(new Unanswered(timedOut ? "No authentic NTS reply before the deadline" : "NTS exchange aborted")),
        {once: true}
      );
    });
    stopped.catch(() => {});

    try {
      const dialing = this.transport.dialDatagram(association.ntpHost, association.ntpPort);
      // The transport cannot be cancelled: an association that opens too late is closed here
      dialing.then(
        (dialed) => {
          if (finished) dialed.close();
          else socket = dialed;
        },
        () => {}
      );
      const datagrams = await Promise.race([
        dialing.catch((e: unknown) => {
          throw new Unanswered(`NTP server is unreachable: ${e instanceof Error ? e.message : "transport error"}`);
        }),
        stopped,
      ]);

      const answered = new Promise<{reply: Exclude<NtsReply, {kind: "ignored"}>; receivedMs: number}>(
        (resolve, reject) => {
          datagrams.onMessage = (datagram) => {
            // First: nothing done with the datagram may count as time the reply was not here
            let receivedMs: number;
            try {
              receivedMs = this.readCounter();
            } catch (e) {
              reject(e);
              return;
            }
            const reply = parseNtsReply(datagram, {s2cKey: association.s2cKey, uniqueId, transmitTimestamp});
            // Forged, replayed, duplicated or stray: an authentic reply may still arrive
            if (reply.kind === "ignored") return;
            if (reply.kind === "kiss" && !reply.authenticated) {
              // Anyone on the path can make this packet. It counts only if nothing authentic comes.
              unauthenticatedKiss ??= reply.code;
              return;
            }
            resolve({reply, receivedMs});
          };
          datagrams.onClose = (error) =>
            reject(new Unanswered(`NTP association closed: ${error?.message ?? "by the transport"}`));
        }
      );
      answered.catch(() => {});

      sentMs = this.readCounter();
      this.unanswered++;
      // Until an authentic reply says otherwise, the next request waits out the retry backoff
      this.nextRequestMs =
        sentMs + Math.min(this.retryIntervalMs * 2 ** Math.min(this.unanswered - 1, 32), this.pollIntervalMs);
      nakWasPending = this.nakPending;
      sent = true;
      datagrams.send(request);

      const {reply, receivedMs} = await Promise.race([answered, stopped]);
      if (reply.kind === "invalid") throw new Error(`Authentic NTS reply is unusable: ${reply.reason}`);
      if (reply.kind === "kiss") {
        this.applyKiss(reply.code, sentMs);
        throw new Error(`NTP server answered with kiss code ${reply.code}`);
      }

      // An authentic reply: the association works, whatever the reply says about time.
      // RFC 8915 4.2 lets the key exchange backoff start over.
      this.unanswered = 0;
      this.nakPending = false;
      this.keyExchangeAttempts = 0;
      this.nextRequestMs = sentMs + this.pollIntervalMs;
      this.leapSecondAnnounced = reply.header.leap === 1 || reply.header.leap === 2;
      for (const fresh of reply.cookies) {
        if (association.cookies.length < MAX_COOKIES) association.cookies.push(fresh);
      }
      const sample = this.sampleFromReply(reply.header, association, sentMs, receivedMs);
      this.cached = sample;
      this.cachedUntilMs = sentMs + this.pollIntervalMs;
      return sample;
    } catch (e) {
      // Never left this process: still unused, and an unreachable network must not eat the cookies
      if (!sent && this.association === association) association.cookies.unshift(cookie);
      if (e instanceof Unanswered) {
        if (timedOut && unauthenticatedKiss !== null) this.applyKiss(unauthenticatedKiss, sentMs);
        // "wait until the next poll for a valid NTS-protected response, and if none is received,
        // initiate a fresh NTS-KE handshake" (RFC 8915 5.7)
        if (nakWasPending && this.association === association) this.dropAssociation();
      }
      throw e;
    } finally {
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      (socket as DatagramSocket | undefined)?.close();
      if (this.exchangeController === controller) this.exchangeController = null;
    }
  }

  /** RFC 5905 7.4 and RFC 8915 5.7 */
  private applyKiss(code: string, sentMs: number): void {
    switch (code) {
      case "NTSN":
        this.nakPending = true;
        break;
      case "RATE":
        // "the client MUST immediately reduce its polling interval to that server and continue
        // to reduce it each time it receives a RATE kiss code"
        this.pollIntervalMs = Math.min(this.pollIntervalMs * 2, this.maxPollIntervalMs);
        this.nextRequestMs = Math.max(this.nextRequestMs, sentMs + this.pollIntervalMs);
        break;
      case "DENY":
      case "RSTR":
        // "the client MUST demobilize any associations to that server and stop sending packets"
        this.denied = `NTP server denied access (${code}); reconstruct the time source to try again`;
        this.cached = null;
        this.dropAssociation();
        break;
      default:
      // "Other than the above conditions, KoD packets have no protocol significance"
    }
  }

  private sampleFromReply(
    header: NtpServerHeader,
    association: NtsAssociation,
    sentMs: number,
    receivedMs: number
  ): TimeSample {
    // RFC 5905 Figure 9 and Figure 11
    if (header.leap === 3) throw new Error("NTP server is not synchronized (leap indicator 3)");
    if (header.stratum < 1 || header.stratum > 15) throw new Error(`NTP server has unusable stratum ${header.stratum}`);
    // "a value of zero is a special case representing unknown or unsynchronized time" (RFC 5905 section 6)
    if (header.transmitSeconds === 0 && header.transmitFraction === 0) {
      throw new Error("NTP server sent no transmit timestamp");
    }
    // "The synchronization distance (LAMBDA) equal to EPSILON + DELTA / 2 represents the maximum
    // error due to all causes" (RFC 5905 section 4), plus the precision of the timestamp itself
    const serverErrorMs =
      header.rootDelayMs / 2 +
      header.rootDispersionMs +
      2 ** header.precisionExponent * 1000 +
      this.additionalServerErrorMs;
    if (!Number.isFinite(serverErrorMs) || serverErrorMs > this.maxServerErrorMs + this.additionalServerErrorMs) {
      throw new Error("NTP server's own error bound exceeds the limit");
    }
    const serverTimeMs = ntpTimestampToUnixMs(header.transmitSeconds, header.transmitFraction, this.eraPivotUnixMs);
    if (!isValidTimeMs(serverTimeMs)) throw new Error("NTP server timestamp is out of range");
    // RFC 8915 8.5: time must be consistent with the certificate that authenticated the keys.
    // That certificate was checked against a system clock which may itself be wrong.
    if (serverTimeMs < association.certificateNotBeforeMs || serverTimeMs > association.certificateNotAfterMs) {
      if (this.association === association) this.dropAssociation();
      throw new Error("NTP server time is outside the validity period of the NTS-KE certificate");
    }
    return timeSampleFromExchange(
      {serverTimeMs, serverErrorMs, sentMonotonicMs: sentMs, receivedMonotonicMs: receivedMs},
      this.maxDriftPpm
    );
  }

  private dropAssociation(): void {
    if (this.association === null) return;
    this.association.c2sKey.fill(0);
    this.association.s2cKey.fill(0);
    this.association.cookies.length = 0;
    this.association = null;
    this.nakPending = false;
  }

  private readCounter(): number {
    const now = this.monotonicNowMs();
    if (!Number.isFinite(now) || now < 0) throw this.unavailable("Elapsed-time counter returned an invalid reading");
    return now;
  }

  private unavailable(message: string): ClockUnavailableError {
    return new ClockUnavailableError(`${this.operatorId}: ${message}`);
  }
}
