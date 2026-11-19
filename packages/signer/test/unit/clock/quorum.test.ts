import {afterEach, describe, expect, it, vi} from "vitest";
import {
  QuorumClock,
  QuorumClockOptions,
  TimeSample,
  combineTimeIntervals,
  timeSampleFromExchange,
} from "../../../src/clock/quorum.js";
import {TimeInterval} from "../../../src/clock.js";
import {SignerErrorCode} from "../../../src/util/errors.js";
import {deferred} from "../../utils/defer.js";

const BASE = 1_700_000_000_000;
const NO_TIME = {code: SignerErrorCode.TIME_UNAVAILABLE};

function setup(opts: Partial<QuorumClockOptions> = {}) {
  let mono = 0;
  const readers = Array.from({length: 5}, () =>
    vi.fn(
      async (): Promise<TimeSample> => ({earliestMs: BASE - 20 + mono, latestMs: BASE + 20 + mono, monotonicMs: mono})
    )
  );
  const clock = new QuorumClock({
    sources: readers.map((sample, index) => ({operatorId: `operator-${index}`, sample})),
    monotonicNowMs: () => mono,
    maxDriftPpm: 500,
    ...opts,
  });
  return {
    clock,
    readers,
    setMono: (value: number) => {
      mono = value;
    },
  };
}

describe("QuorumClock", () => {
  afterEach(() => vi.useRealTimers());

  it("bounds time despite one arbitrarily wrong operator", async () => {
    const {clock, readers} = setup();
    readers[0].mockResolvedValue({earliestMs: BASE + 60_000, latestMs: BASE + 60_001, monotonicMs: 0});
    await expect(clock.nowMs()).resolves.toBe(BASE);
    expect(clock.estimateNowMs()).toBe(BASE);
    expect(readers.every((read) => read.mock.calls.length === 1)).toBe(true);
  });

  it("retains the fault budget with one missing and one wrong operator", async () => {
    const {clock, readers} = setup();
    readers[0].mockRejectedValue(Error("unreachable"));
    readers[1].mockResolvedValue({earliestMs: BASE + 60_000, latestMs: BASE + 60_001, monotonicMs: 0});
    await expect(clock.nowMs()).resolves.toBe(BASE);
  });

  it("treats a throwing sample accessor as a failed source without hanging the round", async () => {
    const {clock, readers} = setup();
    readers[0].mockResolvedValue({
      get earliestMs(): number {
        throw new Error("malformed adapter result");
      },
      latestMs: BASE,
      monotonicMs: 0,
    });
    await expect(clock.nowMs()).resolves.toBe(BASE);
  });

  it("does not reduce the minimum source count when replies are suppressed", async () => {
    const {clock, readers} = setup();
    readers[0].mockRejectedValue(Error("unreachable"));
    readers[1].mockRejectedValue(Error("unreachable"));
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("rejects disagreement rather than selecting a median point", async () => {
    const {clock, readers} = setup();
    readers.forEach((reader, i) =>
      reader.mockResolvedValue({earliestMs: BASE + 1000 * i, latestMs: BASE + 1000 * i + 1, monotonicMs: 0})
    );
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
  });

  it("projects to a common instant, grows uncertainty, and ignores system clock changes", async () => {
    const {clock, setMono} = setup();
    await clock.nowMs();
    vi.spyOn(Date, "now").mockReturnValue(0);
    setMono(60_000);
    const interval = await clock.nowIntervalMs();
    expect(interval.earliestMs).toBeLessThanOrEqual(BASE + 60_000 - 49);
    expect(interval.latestMs).toBeGreaterThanOrEqual(BASE + 60_000 + 50);
    vi.restoreAllMocks();
  });

  it("ages early responses while waiting for other sources", async () => {
    const {clock, readers, setMono} = setup();
    const gate = deferred<TimeSample>();
    readers[4].mockReturnValue(gate.promise);
    const reading = clock.nowIntervalMs();
    await Promise.resolve();
    setMono(1000);
    gate.resolve({earliestMs: BASE + 980, latestMs: BASE + 1020, monotonicMs: 1000});
    const interval = await reading;
    expect(interval.earliestMs).toBeLessThanOrEqual(BASE + 1000);
    expect(interval.latestMs).toBeGreaterThanOrEqual(BASE + 1000);
    expect(interval.earliestMs).toBeGreaterThan(BASE + 900);
  });

  it("shares concurrent refreshes and aborts hung sources", async () => {
    vi.useFakeTimers();
    const {clock, readers} = setup();
    let signal: AbortSignal | undefined;
    const hung = vi.fn((value: AbortSignal) => {
      signal = value;
      return new Promise<TimeSample>(() => {});
    });
    // Construct with the hung adapter before source configuration is copied.
    const other = new QuorumClock({
      sources: [
        {operatorId: "hung", sample: hung},
        ...readers.slice(1).map((sample, i) => ({operatorId: `${i}`, sample})),
      ],
      monotonicNowMs: () => 0,
      maxDriftPpm: 500,
      sourceTimeoutMs: 100,
    });
    const results = Promise.all([other.nowMs(), other.nowMs()]);
    await vi.advanceTimersByTimeAsync(100);
    await expect(results).resolves.toEqual([BASE, BASE]);
    expect(hung).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("refuses stale adapter caches instead of resetting their age", async () => {
    const {clock, readers, setMono} = setup();
    for (const read of readers) read.mockResolvedValue({earliestMs: BASE, latestMs: BASE, monotonicMs: 0});
    await clock.nowMs();
    setMono(128_001);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("does not keep serving time after a failed refresh and backs off requests", async () => {
    const {clock, readers, setMono} = setup();
    await clock.nowMs();
    for (const read of readers) read.mockRejectedValue(Error("down"));
    setMono(64_000);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    expect(readers[0]).toHaveBeenCalledTimes(2);
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("retains continuity evidence across a failed round", async () => {
    const {clock, readers, setMono} = setup();
    await clock.nowMs();
    for (const read of readers) read.mockRejectedValueOnce(Error("down"));
    setMono(64_000);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    for (const read of readers) read.mockResolvedValue({earliestMs: BASE, latestMs: BASE + 1, monotonicMs: 65_000});
    setMono(65_000);
    await expect(clock.nowMs()).rejects.toThrow("discontinuity");
  });

  it.each([Number.NaN, Infinity, -1])("fails closed on invalid counter %s", async (now) => {
    const {clock, setMono} = setup();
    await clock.nowMs();
    setMono(now);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
    setMono(1);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
  });

  it("latches a counter rollback or a disjoint new quorum until reinitialization", async () => {
    const {clock, setMono, readers} = setup();
    await clock.nowMs();
    setMono(64_000);
    for (const read of readers) read.mockResolvedValue({earliestMs: BASE, latestMs: BASE + 1, monotonicMs: 64_000});
    await expect(clock.nowMs()).rejects.toThrow("discontinuity");
    setMono(65_000);
    await expect(clock.nowMs()).rejects.toThrow("discontinuity");

    const second = setup();
    second.setMono(100);
    await second.clock.nowMs();
    second.setMono(99);
    await expect(second.clock.nowMs()).rejects.toThrow("backwards");
  });

  it.each([
    {earliestMs: Number.NaN, latestMs: BASE, monotonicMs: 0},
    {earliestMs: BASE, latestMs: Infinity, monotonicMs: 0},
    {earliestMs: BASE + 1, latestMs: BASE, monotonicMs: 0},
    {earliestMs: BASE, latestMs: BASE, monotonicMs: 1},
    {earliestMs: BASE, latestMs: BASE + 2001, monotonicMs: 0},
  ])("invalid samples cannot vote: %j", async (sample) => {
    const {clock, readers} = setup();
    readers[0].mockResolvedValue(sample);
    readers[1].mockResolvedValue(sample);
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
  });

  it("refuses a previously good sample when drift consumes the error budget", async () => {
    const {clock, readers, setMono} = setup({maxErrorMs: 50});
    await clock.nowMs();
    setMono(61_000);
    for (const read of readers) read.mockRejectedValue(Error("down"));
    await expect(clock.nowMs()).rejects.toMatchObject(NO_TIME);
  });

  it("rejects duplicate operators and unsafe configuration", () => {
    const source = {operatorId: "operator", sample: async () => ({earliestMs: BASE, latestMs: BASE, monotonicMs: 0})};
    expect(() => setup({sources: [source, source, source, source]})).toThrow("distinct");
    for (const opts of [{minSources: 3}, {maxFaultySources: -1}, {maxErrorMs: 1001}, {maxDriftPpm: Number.NaN}]) {
      expect(() => setup(opts)).toThrow();
    }
  });
});

describe("authenticated exchange interval", () => {
  it("contains receipt time for asymmetric paths, processing delays, server error and counter drift", () => {
    for (const forward of [0, 20, 400]) {
      for (const processing of [0, 100]) {
        for (const reverse of [0, 20, 400]) {
          for (const serverError of [-10, 0, 10]) {
            for (const rate of [0.9995, 1, 1.0005]) {
              const elapsed = forward + processing + reverse;
              const result = timeSampleFromExchange(
                {
                  serverTimeMs: BASE + forward + processing + serverError,
                  serverErrorMs: 10,
                  sentMonotonicMs: 1000,
                  receivedMonotonicMs: 1000 + elapsed * rate,
                },
                500
              );
              expect(result.earliestMs).toBeLessThanOrEqual(BASE + elapsed);
              expect(result.latestMs).toBeGreaterThanOrEqual(BASE + elapsed);
            }
          }
        }
      }
    }
  });

  it("rejects latency that exhausts the one-second error budget", () => {
    expect(() =>
      timeSampleFromExchange(
        {
          serverTimeMs: BASE,
          serverErrorMs: 10,
          sentMonotonicMs: 0,
          receivedMonotonicMs: 2000,
        },
        500
      )
    ).toThrow("invalid time interval");
  });
});

describe("interval quorum proof checks", () => {
  const interval = (earliestMs: number, latestMs: number): TimeInterval => ({earliestMs, latestMs});

  it("preserves all disconnected feasible regions, not a convenient narrow cluster", () => {
    const result = combineTimeIntervals([interval(0, 10), interval(0, 10), interval(0, 2), interval(8, 10)], 1);
    expect(result).toEqual(interval(0, 10));
  });

  it("counts shared endpoints as closed intervals", () => {
    expect(combineTimeIntervals([interval(0, 1), interval(1, 2), interval(1, 3), interval(8, 9)], 1)).toEqual(
      interval(1, 1)
    );
  });

  it("exhaustively contains truth for three honest intervals and any one faulty interval", () => {
    // Independent oracle: choose true time first, then all bounded intervals consistent with it.
    const all: TimeInterval[] = [];
    for (let low = 0; low <= 6; low++) {
      for (let high = low; high <= 6; high++) all.push(interval(low, high));
    }
    let checked = 0;
    for (let truth = 0; truth <= 6; truth++) {
      const honest = all.filter((value) => value.earliestMs <= truth && truth <= value.latestMs);
      for (const a of honest) {
        for (const b of honest) {
          for (const c of honest) {
            for (const faulty of all) {
              const bound = combineTimeIntervals([a, faulty, b, c], 1);
              if (bound.earliestMs > truth || bound.latestMs < truth) throw new Error(`Excluded truth ${truth}`);
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100_000);
  });
});
