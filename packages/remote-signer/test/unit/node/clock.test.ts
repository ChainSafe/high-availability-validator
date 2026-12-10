import {afterEach, describe, expect, it, vi} from "vitest";
import {QuorumClock, SystemClock} from "@lodestar/clock";
import {ClockPayload} from "../../../src/bundle/types.js";
import {DEFAULT_TIME_SOURCES, NodeClock, createClock} from "../../../src/node/clock.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {fakeTimeSources} from "../../utils/clock.js";
import {testLogger} from "../../utils/node.js";

const platform = new NonePlatform();
/** What a TEE's platform says of itself: its host is not trusted */
const enclave = Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false});
const OPERATORS = DEFAULT_TIME_SOURCES.map((source) => source.operator);

describe("createClock", () => {
  let clock: NodeClock | undefined;

  afterEach(async () => {
    await clock?.close();
    clock = undefined;
    vi.useRealTimers();
  });

  it("uses the host clock on a trusted host that names no time sources", async () => {
    const fake = fakeTimeSources();
    clock = await createClock({platform, logger: testLogger, createTimeSource: fake.create});
    expect(clock.kind).toBe("system");
    expect(clock.clock).toBeInstanceOf(SystemClock);
    expect(fake.created).toHaveLength(0);
  });

  it("takes time from the default operators in a TEE, through the platform", async () => {
    const fake = fakeTimeSources();
    clock = await createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: fake.create,
      startRetryMs: 1,
    });
    expect(clock.kind).toBe("quorum");
    expect(clock.clock).toBeInstanceOf(QuorumClock);
    expect(fake.created.map((options) => options.operatorId)).toEqual(OPERATORS);
    // Nothing reaches a time source except through the platform
    expect(fake.created.every((options) => options.transport === enclave)).toBe(true);
    const interval = clock.clock.nowIntervalMs();
    expect(interval.earliestMs).toBeLessThanOrEqual(Date.now());
    expect(interval.latestMs).toBeGreaterThanOrEqual(Date.now());
    expect(interval.latestMs - interval.earliestMs).toBeLessThan(200);
  });

  it("has one default per organisation, enough for a quorum with one of them down", () => {
    expect(new Set(OPERATORS.map((operator) => operator.toLowerCase())).size).toBe(OPERATORS.length);
    // QuorumClock: four operators must answer
    expect(OPERATORS.length).toBeGreaterThanOrEqual(5);
  });

  it("takes the bundle's time sources in place of the defaults, on any platform", async () => {
    const config: ClockPayload = {
      sources: ["a", "b", "c", "d"].map((operator) => ({
        operator,
        host: `nts.${operator}.example`,
        port: 4461,
        ntpServers: [`ntp.${operator}.example:123`],
        ca: "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n",
      })),
    };
    const fake = fakeTimeSources();
    clock = await createClock({
      platform,
      config,
      logger: testLogger,
      createTimeSource: fake.create,
      startRetryMs: 1,
    });
    expect(clock.kind).toBe("quorum");
    expect(fake.created).toHaveLength(4);
    expect(fake.created[1]).toMatchObject({
      operatorId: "b",
      host: "nts.b.example",
      port: 4461,
      allowedNtpServers: ["ntp.b.example:123"],
      tls: {ca: config.sources[1].ca},
    });
  });

  it("starts with one operator unreachable and another one lying", async () => {
    const fake = fakeTimeSources({[OPERATORS[0]]: {unreachable: true}, [OPERATORS[1]]: {offsetMs: 3_600_000}});
    clock = await createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: fake.create,
      startRetryMs: 1,
    });
    const interval = clock.clock.nowIntervalMs();
    expect(interval.earliestMs).toBeLessThanOrEqual(Date.now());
    expect(interval.latestMs).toBeGreaterThanOrEqual(Date.now());
  });

  it("refuses to start without a quorum and leaves nothing open", async () => {
    const down = Object.fromEntries(
      OPERATORS.slice(0, OPERATORS.length - 3).map((operator) => [operator, {unreachable: true}])
    );
    const fake = fakeTimeSources(down);
    await expect(
      createClock({platform: enclave, logger: testLogger, createTimeSource: fake.create, startRetryMs: 1})
    ).rejects.toThrow(/No time from a quorum of \d+ time sources: .*no route/);
    expect(fake.closed.sort()).toEqual([...OPERATORS].sort());
  });

  it("says per operator why there is no quorum", async () => {
    const fake = fakeTimeSources({
      [OPERATORS[0]]: {unreachable: true},
      [OPERATORS[1]]: {silent: true},
      [OPERATORS[2]]: {silent: true},
    });
    const starting = createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: (options) => ({
        ...fake.create(options),
        status: () => ({
          state: "associated",
          lastError: fake.operators[options.operatorId]?.silent ? "no reply" : null,
        }),
      }),
      startRetryMs: 1,
    });
    await expect(starting).rejects.toThrow(
      `${OPERATORS[0]}: no route; ${OPERATORS[1]}: no reply; ${OPERATORS[2]}: no reply; ${OPERATORS[3]}: answered`
    );
  });

  it("tries again when the first round has no quorum", async () => {
    // Only the timers are fake: the fake operators answer from this machine's clock
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"]});
    const fake = fakeTimeSources(
      Object.fromEntries(OPERATORS.slice(0, 3).map((operator) => [operator, {silent: true}]))
    );
    const starting = createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: fake.create,
      startRetryMs: 50,
    });
    setTimeout(() => {
      fake.operators = {};
    }, 20);
    await vi.advanceTimersByTimeAsync(50);
    clock = await starting;
    expect(() => clock?.clock.nowIntervalMs()).not.toThrow();
  });

  it("refuses to start when the operators disagree", async () => {
    const fake = fakeTimeSources({[OPERATORS[0]]: {offsetMs: 60_000}, [OPERATORS[1]]: {offsetMs: -60_000}});
    await expect(
      createClock({platform: enclave, logger: testLogger, createTimeSource: fake.create, startRetryMs: 1})
    ).rejects.toThrow("No time from a quorum");
  });

  it("gives no time once its samples are too old, and none after close", async () => {
    let mono = 1_000;
    const fake = fakeTimeSources();
    clock = await createClock({
      platform: enclave,
      logger: testLogger,
      createTimeSource: fake.create,
      monotonicNowMs: () => mono,
    });
    expect(() => clock?.clock.nowIntervalMs()).not.toThrow();
    // QuorumClock: a sample is used for at most 128 s. No timer has run: the counter is the test's.
    mono += 129_000;
    expect(() => clock?.clock.nowIntervalMs()).toThrow("No fresh time quorum");
    expect(clock.clock.estimateNowMs()).toBeNull();

    await clock.close();
    expect(fake.closed.sort()).toEqual([...OPERATORS].sort());
    expect(() => clock?.clock.nowIntervalMs()).toThrow("Clock is closed");
  });
});
