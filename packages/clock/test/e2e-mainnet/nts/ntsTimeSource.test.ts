import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from "vitest";
import {ClockUnavailableError, NtsTimeSource, NtsTimeSourceOptions, TimeSample} from "../../../src/index.js";
import {ntpTimestampToUnixMs} from "../../../src/nts/packet.js";
import {FakeDatagram, FakeNetwork, FakeNtsServer, TestPki, createTestPki, ntpTimestamp} from "../../utils/ntsServer.js";

const HOST = "nts.example.test";
/** The fake UTC of these tests starts at the real time, so the test certificates are valid in it */
const BASE = Date.now();
const DRIFT_PPM = 500;

let pki: TestPki;
let mono = 0;
let server: FakeNtsServer;
let network: FakeNetwork;
const sources: NtsTimeSource[] = [];
const servers: FakeNtsServer[] = [];

const utcNow = (): number => BASE + mono;
const signal = (): AbortSignal => new AbortController().signal;

function source(opts: Partial<NtsTimeSourceOptions> = {}): NtsTimeSource {
  const created = new NtsTimeSource({
    operatorId: "example",
    host: HOST,
    port: 4460,
    transport: network,
    monotonicNowMs: () => mono,
    maxDriftPpm: DRIFT_PPM,
    tls: {ca: pki.caPem},
    exchangeTimeoutMs: 60,
    keyExchangeTimeoutMs: 5000,
    ...opts,
  });
  sources.push(created);
  return created;
}

async function startServer(opts: Partial<Parameters<typeof FakeNtsServer.start>[0]> = {}): Promise<FakeNtsServer> {
  const started = await FakeNtsServer.start({host: HOST, pki, nowMs: utcNow, ...opts});
  servers.push(started);
  return started;
}

/** Deliver nothing: the request is lost */
const drop = (): void => {};

function contains(sample: TimeSample, utcMs: number): boolean {
  return sample.earliestMs <= utcMs && utcMs <= sample.latestMs;
}

beforeAll(() => {
  pki = createTestPki();
});

afterAll(() => {
  pki.remove();
});

beforeEach(async () => {
  mono = 5_000;
  network = new FakeNetwork();
  server = await startServer();
  network.add(server);
});

afterEach(async () => {
  for (const created of sources.splice(0)) created.close();
  await Promise.all(servers.splice(0).map((started) => started.close()));
});

describe("NtsTimeSource", () => {
  it("establishes an association and returns an interval that contains the server's time", async () => {
    const nts = source();
    expect(nts.status().state).toBe("idle");
    await nts.establish();
    expect(nts.status()).toMatchObject({state: "associated", ntpServer: `${HOST}:123`, unusedCookies: 8});
    expect(network.dialed).toEqual([{host: HOST, port: 4460}]);

    server.onRequest = (request, socket) => {
      const reply = server.reply(request);
      // 40 ms on the counter between request and reply
      mono += 40;
      socket.deliver(reply);
    };
    const sentAt = mono;
    const sample = await nts.sample(signal());
    expect(network.datagramsDialed).toEqual([{host: HOST, port: 123}]);
    expect(sample.monotonicMs).toBe(sentAt + 40);
    // Server error: root delay 10 ms / 2 + root dispersion 5 ms + precision 2^-20 s
    const serverTime = BASE + sentAt;
    expect(sample.earliestMs).toBeLessThanOrEqual(serverTime - 10);
    expect(sample.earliestMs).toBeGreaterThanOrEqual(serverTime - 12);
    // The whole round trip is added on the late side only
    expect(sample.latestMs).toBeGreaterThanOrEqual(serverTime + 10 + 40);
    expect(sample.latestMs).toBeLessThanOrEqual(serverTime + 12 + 41);
    expect(contains(sample, utcNow())).toBe(true);
    expect(nts.status()).toMatchObject({unusedCookies: 8, unansweredRequests: 0, lastError: null});
    // The socket of the exchange is closed
    expect(server.datagrams.every((socket) => socket.closed)).toBe(true);
  });

  it("sends each cookie once and asks for as many as it is short of eight", async () => {
    const nts = source({minPollIntervalMs: 1});
    await nts.establish();
    for (let i = 0; i < 12; i++) {
      mono += 10;
      await nts.sample(signal());
    }
    expect(server.requests).toHaveLength(12);
    expect(server.reusedCookies).toBe(0);
    expect(new Set(server.requests.map((request) => request.cookie.toString("hex"))).size).toBe(12);
    // Eight held, one taken: zero placeholders gives one cookie back
    expect(server.requests.map((request) => request.placeholders)).toEqual(Array(12).fill(0));
    expect(server.requests.every((request) => request.authentic)).toBe(true);
    expect(new Set(server.requests.map((request) => request.uniqueId.toString("hex"))).size).toBe(12);
    expect(new Set(server.requests.map((request) => request.transmit.toString("hex"))).size).toBe(12);
    expect(nts.status().unusedCookies).toBe(8);
    expect(server.keExchanges).toBe(1);
  });

  it("makes up for lost replies with placeholders", async () => {
    const nts = source({minPollIntervalMs: 1, retryIntervalMs: 1});
    await nts.establish();
    const answer = server.onRequest;
    server.onRequest = drop;
    for (let i = 0; i < 3; i++) {
      mono += 100;
      await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply before the deadline");
    }
    expect(nts.status()).toMatchObject({unusedCookies: 5, unansweredRequests: 3});
    server.onRequest = answer;
    mono += 100;
    await nts.sample(signal());
    // Four held after taking one: three placeholders bring four cookies back
    expect(server.requests.at(-1)?.placeholders).toBe(3);
    expect(nts.status()).toMatchObject({unusedCookies: 8, unansweredRequests: 0});
    expect(server.reusedCookies).toBe(0);
  });

  it("returns the answered sample unchanged inside the poll interval", async () => {
    const nts = source({minPollIntervalMs: 16_000});
    await nts.establish();
    const first = await nts.sample(signal());
    mono += 15_999;
    const cached = await nts.sample(signal());
    expect(cached).toEqual(first);
    expect(cached).not.toBe(first);
    expect(server.requests).toHaveLength(1);
    mono += 1;
    const second = await nts.sample(signal());
    expect(second.monotonicMs).toBe(first.monotonicMs + 16_000);
    expect(server.requests).toHaveLength(2);
  });

  it("falls back to the last authentic sample when a request goes unanswered", async () => {
    const nts = source({minPollIntervalMs: 1000});
    await nts.establish();
    const first = await nts.sample(signal());
    server.onRequest = drop;
    mono += 2000;
    expect(await nts.sample(signal())).toEqual(first);
    expect(nts.status()).toMatchObject({unansweredRequests: 1});
    expect(nts.status().lastError).toContain("No authentic NTS reply");
    expect(nts.status().lastSampleAgeMs).toBe(2000);
  });

  describe("hostile network", () => {
    let nts: NtsTimeSource;
    beforeEach(async () => {
      nts = source({minPollIntervalMs: 1, retryIntervalMs: 1});
      await nts.establish();
    });

    async function unanswered(): Promise<void> {
      await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply before the deadline");
    }

    it("ignores garbage and forged replies and still takes the authentic one", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(Buffer.alloc(0));
        socket.deliver(Buffer.alloc(47));
        socket.deliver(Buffer.alloc(48));
        socket.deliver(Buffer.alloc(4096, 0xff));
        socket.deliver(request.packet);
        // Right identifier, wrong key, far-future time
        socket.deliver(server.reply(request, {key: Buffer.alloc(32, 7), timeMs: utcNow() + 3_600_000}));
        // No authenticator at all
        socket.deliver(server.reply(request, {authenticated: false, timeMs: utcNow() + 3_600_000}));
        socket.deliver(server.reply(request));
      };
      const sample = await nts.sample(signal());
      expect(contains(sample, utcNow())).toBe(true);
    });

    it("never accepts a reply that only a forger could have made", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(server.reply(request, {key: Buffer.alloc(32, 7)}));
        socket.deliver(server.reply(request, {authenticated: false}));
      };
      await unanswered();
    });

    it.each([
      ["the transmit timestamp", 40],
      ["the stratum", 1],
      ["the root dispersion", 11],
      ["the unique identifier", 60],
      ["the nonce", 48 + 36 + 8],
      ["the tag", 48 + 36 + 8 + 16],
      ["the encrypted cookies", 48 + 36 + 8 + 16 + 16 + 5],
    ])("ignores a reply with a flipped bit in %s", async (_what, offset) => {
      server.onRequest = (request, socket) => {
        const reply = server.reply(request);
        reply[offset] ^= 0x01;
        socket.deliver(reply);
      };
      await unanswered();
    });

    it("ignores a reply to an earlier request", async () => {
      let earlier: Buffer | undefined;
      server.onRequest = (request, socket) => {
        if (earlier === undefined) {
          earlier = server.reply(request);
          socket.deliver(earlier);
        } else {
          // Authentic under the same key, but for the other request's identifier
          socket.deliver(earlier);
        }
      };
      const first = await nts.sample(signal());
      mono += 10;
      // Nothing authentic for the second request: the first sample is all there is
      expect(await nts.sample(signal())).toEqual(first);
      expect(nts.status()).toMatchObject({unansweredRequests: 1});
      expect(nts.status().lastError).toContain("No authentic NTS reply before the deadline");
    });

    it("ignores a reply with another request's unique identifier", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(server.reply(request, {uniqueId: Buffer.alloc(32, 1)}));
      };
      await unanswered();
    });

    it("fails on an authentic reply whose origin timestamp is not the request's", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(server.reply(request, {origin: Buffer.alloc(8, 9)}));
      };
      await expect(nts.sample(signal())).rejects.toThrow("origin timestamp does not match");
    });

    it("takes a duplicated reply once", async () => {
      const seen: FakeDatagram[] = [];
      server.onRequest = (request, socket) => {
        const reply = server.reply(request);
        seen.push(socket);
        socket.deliver(reply);
        socket.deliver(reply);
        setImmediate(() => socket.deliver(reply));
      };
      const first = await nts.sample(signal());
      await new Promise((resolve) => setImmediate(resolve));
      expect(seen[0].closed).toBe(true);
      expect(nts.status().unusedCookies).toBe(8);
      mono += 10;
      const second = await nts.sample(signal());
      expect(second.monotonicMs).toBe(first.monotonicMs + 10);
    });

    it("widens the interval by the whole delay of a held-back reply, on the late side", async () => {
      server.onRequest = (request, socket) => {
        const reply = server.reply(request);
        mono += 900;
        socket.deliver(reply);
      };
      const sentAt = mono;
      const sample = await nts.sample(signal());
      const serverTime = BASE + sentAt;
      expect(sample.earliestMs).toBeGreaterThanOrEqual(serverTime - 12);
      expect(sample.earliestMs).toBeLessThanOrEqual(serverTime);
      expect(sample.latestMs).toBeGreaterThanOrEqual(serverTime + 10 + 900);
      expect(contains(sample, utcNow())).toBe(true);
    });

    it("refuses a reply held back so long that the interval is too wide to use", async () => {
      server.onRequest = (request, socket) => {
        const reply = server.reply(request);
        mono += 2100;
        socket.deliver(reply);
      };
      await expect(nts.sample(signal())).rejects.toThrow(ClockUnavailableError);
    });

    it("does not reuse the cookie of a lost request", async () => {
      server.onRequest = drop;
      await unanswered();
      mono += 10;
      await unanswered();
      expect(server.requests).toHaveLength(2);
      expect(server.reusedCookies).toBe(0);
      expect(nts.status().unusedCookies).toBe(6);
    });

    it("fails when the transport closes the association", async () => {
      server.onRequest = (_request, socket) => socket.fail(new Error("port unreachable"));
      await expect(nts.sample(signal())).rejects.toThrow("NTP association closed: port unreachable");
    });

    it("fails when the NTP server cannot be reached", async () => {
      network.beforeDatagram = async () => {
        throw new Error("no route");
      };
      await expect(nts.sample(signal())).rejects.toThrow("NTP server is unreachable: no route");
      // Nothing was sent: the cookie is still unused, and no retry backoff applies
      expect(nts.status()).toMatchObject({unusedCookies: 8, unansweredRequests: 0});
      network.beforeDatagram = async () => {};
      await nts.sample(signal());
      expect(server.reusedCookies).toBe(0);
    });
  });

  describe("server state", () => {
    let nts: NtsTimeSource;
    beforeEach(async () => {
      nts = source({minPollIntervalMs: 1, retryIntervalMs: 1});
      await nts.establish();
    });

    const replyWith = (opts: Parameters<FakeNtsServer["reply"]>[1]): void => {
      server.onRequest = (request, socket) => socket.deliver(server.reply(request, opts));
    };

    it.each([
      ["leap indicator 3", {leap: 3}, "not synchronized"],
      ["stratum 16", {stratum: 16}, "unusable stratum 16"],
      ["stratum 200", {stratum: 200}, "unusable stratum 200"],
      ["a root dispersion of 10 s", {rootDispersionSeconds: 10}, "error bound exceeds the limit"],
      ["a root delay of 5 s", {rootDelaySeconds: 5}, "error bound exceeds the limit"],
      ["a precision of 1 s", {precision: 0}, "error bound exceeds the limit"],
      ["a precision of 2^127 s", {precision: 127}, "error bound exceeds the limit"],
      ["a zero transmit timestamp", {transmit: Buffer.alloc(8)}, "no transmit timestamp"],
      ["NTP version 3", {version: 3}, "not NTP version 4"],
      ["client mode", {mode: 3}, "not in server mode"],
      ["truncated encrypted fields", {extraPlaintext: Buffer.from([2, 4, 0, 9])}, "malformed encrypted"],
    ])("refuses an authentic reply with %s", async (_what, opts, message) => {
      const before = await nts.sample(signal());
      expect(before).toBeDefined();
      mono += 10;
      replyWith(opts);
      await expect(nts.sample(signal())).rejects.toThrow(message);
      // No fallback to the earlier sample: the operator answered, and the answer is not usable
      mono += 10;
      await expect(nts.sample(signal())).rejects.toThrow(message);
      expect(nts.status().lastSampleAgeMs).toBeNull();
    });

    it("adds the configured time-scale allowance to the error bound", async () => {
      const smeared = source({operatorId: "smeared", additionalServerErrorMs: 500});
      await smeared.establish();
      const sample = await smeared.sample(signal());
      expect(sample.earliestMs).toBeLessThanOrEqual(utcNow() - 510);
      expect(sample.latestMs).toBeGreaterThanOrEqual(utcNow() + 510);
    });

    it("refuses time outside the validity period of the certificate, and drops the association", async () => {
      await nts.sample(signal());
      mono += 10;
      // The certificate is valid until tomorrow
      replyWith({timeMs: utcNow() + 3 * 24 * 3600 * 1000});
      await expect(nts.sample(signal())).rejects.toThrow("outside the validity period of the NTS-KE certificate");
      expect(nts.status().state).toBe("idle");
      replyWith({timeMs: utcNow() - 3 * 24 * 3600 * 1000});
      mono += 60_000;
      await expect(nts.sample(signal())).rejects.toThrow("No NTS association");
    });

    it("reads a timestamp of the next NTP era", async () => {
      const farPki = createTestPki("far future CA");
      try {
        // After 7 Feb 2036 the 32-bit seconds have wrapped
        const then = Date.UTC(2040, 0, 1);
        expect(ntpTimestamp(then).readUInt32BE(0)).toBeLessThan(2 ** 31);
        expect(ntpTimestampToUnixMs(ntpTimestamp(then).readUInt32BE(0), 0, Date.UTC(2026, 0, 1))).toBe(then);
        const far = await startServer({
          host: "far.example.test",
          pki: farPki,
          nowMs: () => then + mono,
          validity: {notBefore: new Date(Date.now() - 1000 * 3600), notAfter: new Date(Date.UTC(2045, 0, 1))},
        });
        network.add(far);
        const future = source({operatorId: "far", host: "far.example.test", tls: {ca: farPki.caPem}});
        await future.establish();
        const sample = await future.sample(signal());
        expect(contains(sample, then + mono)).toBe(true);
      } finally {
        farPki.remove();
      }
    });
  });

  describe("kiss codes", () => {
    let nts: NtsTimeSource;
    beforeEach(async () => {
      nts = source({minPollIntervalMs: 1000, retryIntervalMs: 1});
      await nts.establish();
    });

    const kissWith = (code: string, authenticated: boolean): void => {
      server.onRequest = (request, socket) => socket.deliver(server.kiss(request, code, authenticated));
    };

    it("doubles the poll interval on an authentic RATE", async () => {
      kissWith("RATE", true);
      await expect(nts.sample(signal())).rejects.toThrow("kiss code RATE");
      expect(nts.status().pollIntervalMs).toBe(2000);
      const sent = server.requests.length;
      mono += 1999;
      await expect(nts.sample(signal())).rejects.toThrow("NTS polling limit");
      expect(server.requests).toHaveLength(sent);
      mono += 1;
      await expect(nts.sample(signal())).rejects.toThrow("kiss code RATE");
      expect(nts.status().pollIntervalMs).toBe(4000);
    });

    it("stops at the configured ceiling", async () => {
      const capped = source({operatorId: "capped", minPollIntervalMs: 1000, maxPollIntervalMs: 3000});
      await capped.establish();
      kissWith("RATE", true);
      for (let i = 0; i < 4; i++) {
        await expect(capped.sample(signal())).rejects.toThrow("RATE");
        mono += 3000;
      }
      expect(capped.status().pollIntervalMs).toBe(3000);
    });

    it("honours an unauthenticated RATE only when no authentic reply comes", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(server.kiss(request, "RATE"));
        socket.deliver(server.reply(request));
      };
      await nts.sample(signal());
      expect(nts.status().pollIntervalMs).toBe(1000);

      kissWith("RATE", false);
      mono += 1000;
      // The earlier sample is still returned: nothing authentic contradicted it
      await nts.sample(signal());
      expect(nts.status().pollIntervalMs).toBe(2000);
      expect(nts.status().lastError).toContain("No authentic NTS reply");
    });

    it("ignores an unauthenticated kiss code for another request", async () => {
      server.onRequest = (request, socket) => {
        socket.deliver(
          server.reply(request, {stratum: 0, referenceId: "DENY", authenticated: false, uniqueId: Buffer.alloc(32, 3)})
        );
        socket.deliver(
          server.reply(request, {stratum: 0, referenceId: "DENY", authenticated: false, origin: Buffer.alloc(8, 3)})
        );
      };
      await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply");
      expect(nts.status().state).toBe("associated");
    });

    it.each(["DENY", "RSTR"])("stops for good on %s", async (code) => {
      await nts.sample(signal());
      kissWith(code, true);
      mono += 1000;
      await expect(nts.sample(signal())).rejects.toThrow(`kiss code ${code}`);
      expect(nts.status()).toMatchObject({state: "denied", unusedCookies: 0, lastSampleAgeMs: null});
      const sent = server.requests.length;
      mono += 1_000_000;
      await expect(nts.sample(signal())).rejects.toThrow("denied access");
      await expect(nts.establish()).rejects.toThrow("denied access");
      expect(server.requests).toHaveLength(sent);
      expect(server.keExchanges).toBe(1);
    });

    it("discards kiss codes without protocol significance", async () => {
      kissWith("INIT", true);
      await expect(nts.sample(signal())).rejects.toThrow("kiss code INIT");
      expect(nts.status()).toMatchObject({state: "associated", pollIntervalMs: 1000});
    });

    it("runs a new key exchange after an NTS NAK and one more unanswered poll", async () => {
      await nts.sample(signal());
      // The server lost its cookie keys
      server.forgetCookies();
      mono += 1000;
      const first = await nts.sample(signal());
      expect(first).toBeDefined();
      expect(nts.status().state).toBe("associated");
      expect(server.keExchanges).toBe(1);
      mono += 1000;
      // Second poll, again only the NAK: the association is dropped
      await nts.sample(signal());
      expect(nts.status().state).toBe("idle");
      // RFC 8915 4.2: no key exchange for 10 s after the previous one... which was 2 s ago
      mono += 1000;
      await nts.sample(signal());
      expect(server.keExchanges).toBe(1);
      mono += 10_000;
      await nts.sample(signal());
      expect(nts.status().lastError).toContain("No NTS association");
      await expect.poll(() => nts.status().state).toBe("associated");
      expect(server.keExchanges).toBe(2);
      const fresh = await nts.sample(signal());
      expect(fresh.monotonicMs).toBe(mono);
    });

    it("keeps the association when an authentic reply follows the NAK", async () => {
      server.onRequest = (request, socket) => socket.deliver(server.kiss(request, "NTSN"));
      await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply");
      server.onRequest = (request, socket) => socket.deliver(server.reply(request));
      mono += 1000;
      await nts.sample(signal());
      server.onRequest = drop;
      mono += 1000;
      await nts.sample(signal());
      expect(nts.status().state).toBe("associated");
    });
  });

  describe("association lifetime", () => {
    it("runs the key exchange again when the cookies are used up, no sooner than RFC 8915 allows", async () => {
      const nts = source({minPollIntervalMs: 1, retryIntervalMs: 1});
      await nts.establish();
      server.onRequest = drop;
      for (let i = 0; i < 8; i++) {
        mono += 600;
        await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply");
      }
      expect(nts.status()).toMatchObject({unusedCookies: 0, unansweredRequests: 8});
      // 4.8 s after the key exchange: too early for another
      mono += 600;
      await expect(nts.sample(signal())).rejects.toThrow("No NTS association");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(server.keExchanges).toBe(1);
      expect(server.requests).toHaveLength(8);
      await expect(nts.establish()).rejects.toThrow("NTS-KE may not be retried for another");

      mono += 5000;
      await expect(nts.sample(signal())).rejects.toThrow("No NTS association");
      await expect.poll(() => nts.status().unusedCookies).toBe(8);
      expect(server.keExchanges).toBe(2);
      // The second run was a retry: the next one waits 15 s, until a reply proves the association
      for (let i = 0; i < 8; i++) {
        mono += 600;
        await expect(nts.sample(signal())).rejects.toThrow("No authentic NTS reply");
      }
      mono += 10_000 - 4800;
      await expect(nts.establish()).rejects.toThrow("NTS-KE may not be retried for another 5000 ms");
      mono += 5000;
      await nts.establish();
      expect(server.keExchanges).toBe(3);
    });

    it("fails without a key exchange and starts one in the background", async () => {
      const nts = source();
      await expect(nts.sample(signal())).rejects.toThrow("No NTS association");
      await expect.poll(() => nts.status().state).toBe("associated");
      const sample = await nts.sample(signal());
      expect(contains(sample, utcNow())).toBe(true);
    });

    it("shares one key exchange between concurrent callers", async () => {
      const nts = source();
      await Promise.all([nts.establish(), nts.establish(), nts.establish()]);
      await nts.establish();
      expect(server.keExchanges).toBe(1);
    });

    it("follows the negotiated server and port only when they are allowed", async () => {
      server.negotiate = {host: "NTP1.example.test.", port: 4123};
      network.add(server, "ntp1.example.test");
      const strict = source({operatorId: "strict"});
      await expect(strict.establish()).rejects.toThrow("outside the allowed list: ntp1.example.test:4123");
      expect(strict.status().state).toBe("idle");

      const allowed = source({operatorId: "allowed", allowedNtpServers: ["ntp1.example.test:4123"]});
      await allowed.establish();
      await allowed.sample(signal());
      expect(network.datagramsDialed).toEqual([{host: "ntp1.example.test", port: 4123}]);

      // Any server the operator names, on that port only
      const anyHost = source({operatorId: "any-host", allowedNtpServers: ["*:4123"]});
      await anyHost.establish();
      expect(anyHost.status().ntpServer).toBe("ntp1.example.test:4123");
      const otherPort = source({operatorId: "other-port", allowedNtpServers: ["*:123", "ntp1.example.test:124"]});
      await expect(otherPort.establish()).rejects.toThrow("outside the allowed list");
    });

    it("refuses a second exchange while one is pending", async () => {
      const nts = source();
      await nts.establish();
      server.onRequest = drop;
      const pending = nts.sample(signal());
      await expect(nts.sample(signal())).rejects.toThrow("Previous NTS exchange is still pending");
      await expect(pending).rejects.toThrow("No authentic NTS reply");
    });

    it("fails closed on an invalid counter", async () => {
      let broken = false;
      const nts = source({monotonicNowMs: () => (broken ? Number.NaN : mono)});
      await nts.establish();
      broken = true;
      await expect(nts.sample(signal())).rejects.toThrow("invalid reading");
    });
  });

  describe("cancellation", () => {
    it("aborts an exchange and closes its socket", async () => {
      const nts = source({exchangeTimeoutMs: 10_000});
      await nts.establish();
      server.onRequest = drop;
      const controller = new AbortController();
      const pending = nts.sample(controller.signal);
      await expect.poll(() => server.datagrams.length).toBe(1);
      controller.abort();
      await expect(pending).rejects.toThrow("NTS exchange aborted");
      expect(server.datagrams[0].closed).toBe(true);
      // The abandoned request does not block the next one
      server.onRequest = (request, socket) => socket.deliver(server.reply(request));
      mono += 16_000;
      await nts.sample(signal());
    });

    it("closes a datagram association that opens after the abort", async () => {
      const nts = source({exchangeTimeoutMs: 10_000});
      await nts.establish();
      let open: (() => void) | undefined;
      network.beforeDatagram = () =>
        new Promise((resolve) => {
          open = resolve;
        });
      const controller = new AbortController();
      const pending = nts.sample(controller.signal);
      await expect.poll(() => open).toBeDefined();
      controller.abort();
      await expect(pending).rejects.toThrow("NTS exchange aborted");
      open?.();
      await expect.poll(() => server.datagrams.length).toBe(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(server.datagrams[0].closed).toBe(true);
      expect(server.requests).toHaveLength(0);
    });

    it("rejects at once on an aborted signal", async () => {
      const nts = source();
      await nts.establish();
      await expect(nts.sample(AbortSignal.abort())).rejects.toThrow("NTS exchange aborted");
      expect(nts.status().unusedCookies).toBe(8);
    });

    it("aborts a key exchange and closes its connection", async () => {
      server.keScript = () => {
        // Never answers
      };
      const nts = source({keyExchangeTimeoutMs: 60_000});
      const controller = new AbortController();
      const pending = nts.establish(controller.signal);
      await expect.poll(() => server.keExchanges).toBe(1);
      controller.abort();
      await expect(pending).rejects.toThrow("NTS-KE aborted");
      await expect.poll(() => server.keSockets.size).toBe(0);
      expect(network.streams.every((stream) => stream.destroyed)).toBe(true);
    });

    it("times out a key exchange that never answers", async () => {
      server.keScript = () => {};
      const nts = source({keyExchangeTimeoutMs: 100});
      await expect(nts.establish()).rejects.toThrow("NTS-KE did not finish within 100 ms");
      await expect.poll(() => server.keSockets.size).toBe(0);
    });

    it("close() aborts everything and is terminal", async () => {
      const nts = source({exchangeTimeoutMs: 10_000});
      await nts.establish();
      server.onRequest = drop;
      const pending = nts.sample(signal());
      await expect.poll(() => server.datagrams.length).toBe(1);
      nts.close();
      await expect(pending).rejects.toThrow(ClockUnavailableError);
      expect(server.datagrams[0].closed).toBe(true);
      expect(nts.status()).toMatchObject({state: "closed", unusedCookies: 0});
      await expect(nts.sample(signal())).rejects.toThrow("closed");
      await expect(nts.establish()).rejects.toThrow("closed");
    });
  });

  it("rejects invalid options", () => {
    const base: NtsTimeSourceOptions = {
      operatorId: "x",
      host: HOST,
      transport: network,
      monotonicNowMs: () => mono,
      maxDriftPpm: DRIFT_PPM,
    };
    expect(() => new NtsTimeSource({...base, operatorId: " "})).toThrow("operator ID");
    expect(() => new NtsTimeSource({...base, host: "bad host"})).toThrow("Invalid NTS-KE host");
    expect(() => new NtsTimeSource({...base, port: 0})).toThrow("Invalid NTS-KE port");
    expect(() => new NtsTimeSource({...base, maxDriftPpm: Number.NaN})).toThrow("maxDriftPpm");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: []})).toThrow("allowedNtpServers");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["host"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["host:99999"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["*"]})).toThrow("allowedNtpServers entry");
    expect(() => new NtsTimeSource({...base, allowedNtpServers: ["*.example.test:123"]})).toThrow("entry");
    expect(() => new NtsTimeSource({...base, minPollIntervalMs: 0})).toThrow("finite and positive");
    expect(() => new NtsTimeSource({...base, minPollIntervalMs: 10, maxPollIntervalMs: 5})).toThrow("polling");
    expect(() => new NtsTimeSource({...base, additionalServerErrorMs: -1})).toThrow("additionalServerErrorMs");
    expect(() => new NtsTimeSource({...base, eraPivotUnixMs: -1})).toThrow("eraPivotUnixMs");
  });
});
