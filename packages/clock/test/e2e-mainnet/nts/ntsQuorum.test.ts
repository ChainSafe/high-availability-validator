import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {ClockUnavailableError, NtsTimeSource, QuorumClock} from "../../../src/index.js";
import {FakeNetwork, FakeNtsServer, TestPki, createTestPki} from "../../utils/ntsServer.js";

// Five operators, each a complete NTS server, feeding one QuorumClock through the adapter.

const BASE = Date.now();
const OPERATORS = ["alpha", "bravo", "charlie", "delta", "echo"];

let pki: TestPki;
let mono = 0;
let network: FakeNetwork;
let servers: FakeNtsServer[] = [];
let sources: NtsTimeSource[] = [];
let clock: QuorumClock | undefined;

async function setup(): Promise<void> {
  mono = 1_000;
  network = new FakeNetwork();
  servers = await Promise.all(
    OPERATORS.map((name) => FakeNtsServer.start({host: `nts.${name}.test`, pki, nowMs: () => BASE + mono}))
  );
  for (const server of servers) network.add(server);
  sources = OPERATORS.map(
    (name) =>
      new NtsTimeSource({
        operatorId: name,
        host: `nts.${name}.test`,
        transport: network,
        monotonicNowMs: () => mono,
        maxDriftPpm: 500,
        tls: {ca: pki.caPem},
        exchangeTimeoutMs: 80,
        minPollIntervalMs: 1000,
        retryIntervalMs: 1,
      })
  );
  await Promise.all(sources.map((source) => source.establish()));
  clock = new QuorumClock({
    sources,
    monotonicNowMs: () => mono,
    maxDriftPpm: 500,
    sourceTimeoutMs: 200,
    jitterRatio: 0,
  });
}

beforeAll(() => {
  pki = createTestPki();
});

afterAll(() => {
  pki.remove();
});

afterEach(async () => {
  await clock?.close();
  clock = undefined;
  for (const source of sources) source.close();
  await Promise.all(servers.map((server) => server.close()));
});

describe("QuorumClock on NTS time sources", () => {
  it("serves an interval that contains the operators' time", async () => {
    await setup();
    await clock?.start();
    const interval = clock?.nowIntervalMs();
    expect(interval?.earliestMs).toBeLessThanOrEqual(BASE + mono);
    expect(interval?.latestMs).toBeGreaterThanOrEqual(BASE + mono);
    expect((interval?.latestMs ?? 0) - (interval?.earliestMs ?? 0)).toBeLessThan(40);
    expect(clock?.status()).toMatchObject({state: "ready", eligibleOperators: OPERATORS});
    // Time moves with the counter between rounds
    mono += 30_000;
    const later = clock?.nowIntervalMs();
    expect(later?.earliestMs).toBeLessThanOrEqual(BASE + mono);
    expect(later?.latestMs).toBeGreaterThanOrEqual(BASE + mono);
  });

  it("tolerates one operator that lies under a valid key", async () => {
    await setup();
    // Authentic in every way, and an hour ahead
    servers[2].nowMs = () => BASE + mono + 3_600_000;
    await clock?.start();
    const interval = clock?.nowIntervalMs();
    expect(interval?.earliestMs).toBeLessThanOrEqual(BASE + mono);
    expect(interval?.latestMs).toBeGreaterThanOrEqual(BASE + mono);
    expect(interval?.latestMs).toBeLessThan(BASE + mono + 1000);
  });

  it("tolerates one silent operator together with one liar", async () => {
    await setup();
    servers[0].onRequest = () => {};
    servers[1].nowMs = () => BASE + mono - 86_400_000 / 4;
    await clock?.start();
    const interval = clock?.nowIntervalMs();
    expect(interval?.earliestMs).toBeLessThanOrEqual(BASE + mono);
    expect(interval?.latestMs).toBeGreaterThanOrEqual(BASE + mono);
    expect(clock?.status().eligibleOperators).toEqual(OPERATORS.slice(1));
  });

  it("refuses time when the network forges every reply", async () => {
    await setup();
    for (const server of servers) {
      server.onRequest = (request, socket) => {
        socket.deliver(server.reply(request, {key: Buffer.alloc(32, 1), timeMs: BASE + mono + 600_000}));
        socket.deliver(server.reply(request, {authenticated: false, timeMs: BASE + mono + 600_000}));
      };
    }
    await expect(clock?.start()).rejects.toThrow("Insufficient independent time sources");
    expect(() => clock?.nowIntervalMs()).toThrow(ClockUnavailableError);
  });

  it("refuses time with two silent operators", async () => {
    await setup();
    servers[3].onRequest = () => {};
    servers[4].onRequest = () => {};
    await expect(clock?.start()).rejects.toThrow("Insufficient independent time sources");
  });

  it("cannot be moved by a network that delays replies: it only gets wider, then refuses", async () => {
    await setup();
    // Every reply is held for `held` ms of counter time: the round trip its client measures
    let held = 150;
    for (const server of servers) {
      server.onRequest = (request, socket) => {
        const reply = server.reply(request);
        mono += held;
        socket.deliver(reply);
      };
    }
    await clock?.close();
    const options = {sources, monotonicNowMs: () => mono, maxDriftPpm: 500, jitterRatio: 0};
    clock = new QuorumClock(options);
    await clock.start();
    const interval = clock.nowIntervalMs();
    expect(interval.earliestMs).toBeLessThanOrEqual(BASE + mono);
    expect(interval.latestMs).toBeGreaterThanOrEqual(BASE + mono);
    // Wider than an undelayed round by at least one held reply
    expect(interval.latestMs - interval.earliestMs).toBeGreaterThanOrEqual(150);
    await clock.close();

    // Held past what an interval may span: no sample at all
    held = 2_100;
    mono += 5_000;
    clock = new QuorumClock({...options, sourceTimeoutMs: 60_000});
    await expect(clock.start()).rejects.toThrow("Insufficient independent time sources");
    expect(sources.map((source) => source.status().lastSampleAgeMs)).toEqual(Array(5).fill(null));
  });
});
