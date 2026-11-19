import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {ClockUnavailableError, QuorumClock, QuorumClockOptions, SystemClock, TimeSample} from "../../src/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

const BASE = 1_700_000_000_000;
const clocks: QuorumClock[] = [];

function setup(opts: Partial<QuorumClockOptions> = {}) {
  let mono = 0;
  const readers = Array.from({length: 5}, () =>
    vi.fn(
      async (): Promise<TimeSample> => ({
        earliestMs: BASE - 20 + mono,
        latestMs: BASE + 20 + mono,
        monotonicMs: mono,
      })
    )
  );
  const clock = new QuorumClock({
    sources: readers.map((sample, index) => ({operatorId: `operator-${index}`, sample})),
    monotonicNowMs: () => mono,
    maxDriftPpm: 500,
    jitterRatio: 0,
    ...opts,
  });
  clocks.push(clock);
  return {
    clock,
    readers,
    setMono: (value: number): void => {
      mono = value;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  await Promise.all(clocks.splice(0).map((clock) => clock.close()));
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("QuorumClock lifecycle and synchronous reads", () => {
  it("does no I/O before startup or from synchronous reads, even when expired", async () => {
    const {clock, readers, setMono} = setup();
    expect(clock.status().state).toBe("idle");
    expect(() => clock.nowMs()).toThrow(ClockUnavailableError);
    expect(clock.estimateNowMs()).toBeNull();
    expect(readers[0]).not.toHaveBeenCalled();
    await clock.start();
    for (let i = 0; i < 10; i++) expect(clock.nowMs()).toBe(BASE);
    expect(clock.status().state).toBe("ready");
    setMono(128_001); // A paused event loop has not run its background timers.
    expect(() => clock.nowIntervalMs()).toThrow(ClockUnavailableError);
    expect(clock.estimateNowMs()).toBeNull();
    expect(clock.status().state).toBe("unavailable");
    expect(readers[0]).toHaveBeenCalledTimes(1);
  });

  it("shares concurrent startup and makes repeated successful start idempotent", async () => {
    const {clock, readers} = setup();
    const first = clock.start();
    expect(clock.start()).toBe(first);
    await first;
    await clock.start();
    expect(readers[0]).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("refreshes in the background without any signing-time reads", async () => {
    const {clock, readers, setMono} = setup();
    await clock.start();
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(readers[0]).toHaveBeenCalledTimes(2);
    expect(clock.nowIntervalMs()).toEqual({earliestMs: BASE + 63_980, latestMs: BASE + 64_020});
    expect(clock.status().oldestSampleAgeMs).toBe(0);
  });

  it("keeps valid cached reads available during refresh, then fails closed and recovers in the background", async () => {
    const {clock, readers, setMono} = setup();
    await clock.start();
    const gate = deferred<TimeSample>();
    for (const read of readers) read.mockReturnValueOnce(gate.promise);
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(clock.nowMs()).toBeGreaterThan(BASE + 63_999);
    gate.reject(Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(() => clock.nowMs()).toThrow(ClockUnavailableError);
    for (let i = 0; i < 10; i++) expect(clock.estimateNowMs()).toBeNull();
    expect(readers[0]).toHaveBeenCalledTimes(2);
    setMono(65_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clock.nowMs()).toBe(BASE + 65_000);
    expect(clock.status().lastError).toBeNull();
  });

  it("a failed startup rejects readiness, stops timers and permits an explicit retry", async () => {
    const {clock, readers} = setup();
    for (const read of readers) read.mockRejectedValueOnce(Error("offline"));
    await expect(clock.start()).rejects.toBeInstanceOf(ClockUnavailableError);
    expect(() => clock.nowMs()).toThrow(ClockUnavailableError);
    expect(vi.getTimerCount()).toBe(0);
    await clock.start();
    expect(clock.nowMs()).toBe(BASE);
  });

  it("close cancels startup, bounds shutdown even for non-cooperative sources, and discards late results", async () => {
    const gate = deferred<TimeSample>();
    const signals: AbortSignal[] = [];
    const {clock} = setup({
      sources: Array.from({length: 5}, (_, i) => ({
        operatorId: `${i}`,
        sample: (signal) => {
          signals.push(signal);
          return gate.promise;
        },
      })),
    });
    const starting = expect(clock.start()).rejects.toBeInstanceOf(ClockUnavailableError);
    await vi.advanceTimersByTimeAsync(0);
    await clock.close();
    await starting;
    expect(signals).toHaveLength(5);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    gate.resolve({earliestMs: BASE, latestMs: BASE, monotonicMs: 0});
    await vi.advanceTimersByTimeAsync(0);
    expect(clock.status().state).toBe("closed");
    expect(() => clock.nowMs()).toThrow("closed");
    await expect(clock.start()).rejects.toThrow("closed");
    await clock.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closing before the first startup microtask does not open any source", async () => {
    const {clock, readers} = setup();
    const starting = expect(clock.start()).rejects.toThrow("closed");
    await clock.close();
    await starting;
    expect(readers[0]).not.toHaveBeenCalled();
  });

  it("aborts deadlines and quarantines an adapter that ignores cancellation across rounds", async () => {
    const gate = deferred<TimeSample>();
    const signals: AbortSignal[] = [];
    const {clock, readers, setMono} = setup({sourceTimeoutMs: 100});
    readers[0].mockReturnValue(gate.promise);
    // Use an explicitly configured adapter to inspect cancellation too.
    const hung = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return gate.promise;
    });
    const other = setup({
      sourceTimeoutMs: 100,
      sources: [
        {operatorId: "hung", sample: hung},
        ...readers.slice(1).map((sample, i) => ({operatorId: `${i}`, sample})),
      ],
    });
    const starting = other.clock.start();
    await vi.advanceTimersByTimeAsync(100);
    await starting;
    expect(signals[0].aborted).toBe(true);
    expect(other.clock.nowMs()).toBe(BASE);
    other.setMono(64_000);
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(hung).toHaveBeenCalledTimes(1);
    expect(other.clock.nowMs()).toBe(BASE + 64_000);
    gate.resolve({earliestMs: BASE - 999, latestMs: BASE - 999, monotonicMs: 0});
    await vi.advanceTimersByTimeAsync(0);
    expect(other.clock.nowMs()).toBe(BASE + 64_000);
    expect(clock.status().state).toBe("idle");
  });

  it("rejects replies past their elapsed deadline even when the timeout callback has not run", async () => {
    const {clock, readers, setMono} = setup({sourceTimeoutMs: 100});
    const gate = deferred<TimeSample>();
    for (const read of readers) read.mockReturnValue(gate.promise);
    const starting = expect(clock.start()).rejects.toThrow("Insufficient");
    await vi.advanceTimersByTimeAsync(0);
    setMono(101);
    gate.resolve({earliestMs: BASE + 101, latestMs: BASE + 101, monotonicMs: 101});
    await starting;
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("adds polling jitter without polling earlier than the configured delay", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const {clock, readers, setMono} = setup({jitterRatio: 0.1});
    await clock.start();
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(readers[0]).toHaveBeenCalledTimes(1);
    setMono(67_200);
    await vi.advanceTimersByTimeAsync(3200);
    expect(readers[0]).toHaveBeenCalledTimes(2);
  });
});

describe("quorum and platform assumptions", () => {
  it("tolerates one wrong operator and one unavailable operator with a fixed fault budget", async () => {
    const {clock, readers} = setup();
    readers[0].mockRejectedValue(Error("offline"));
    readers[1].mockResolvedValue({earliestMs: BASE + 60_000, latestMs: BASE + 60_001, monotonicMs: 0});
    await clock.start();
    expect(clock.nowMs()).toBe(BASE);
    expect(clock.status().eligibleOperators).toHaveLength(4);
  });

  it("does not reduce the minimum count even when the remaining three sources agree", async () => {
    const {clock, readers} = setup();
    for (const read of readers.slice(0, 2)) read.mockRejectedValue(Error("offline"));
    await expect(clock.start()).rejects.toThrow("Insufficient");
  });

  it("rejects disagreement rather than choosing a median", async () => {
    const {clock, readers} = setup();
    readers.forEach((read, i) =>
      read.mockResolvedValue({earliestMs: BASE + i * 1000, latestMs: BASE + i * 1000 + 1, monotonicMs: 0})
    );
    await expect(clock.start()).rejects.toThrow("disagree");
  });

  it("treats throwing sample accessors as failed sources without hanging startup", async () => {
    const {clock, readers} = setup();
    readers[0].mockResolvedValue({
      get earliestMs(): number {
        throw Error("bad getter");
      },
      latestMs: BASE,
      monotonicMs: 0,
    });
    await clock.start();
    expect(clock.nowMs()).toBe(BASE);
  });

  it("projects to a common instant and expands uncertainty without consulting wall time", async () => {
    const {clock, readers, setMono} = setup();
    const gate = deferred<TimeSample>();
    readers[4].mockReturnValueOnce(gate.promise);
    const starting = clock.start();
    await vi.advanceTimersByTimeAsync(0);
    setMono(1000);
    gate.resolve({earliestMs: BASE + 980, latestMs: BASE + 1020, monotonicMs: 1000});
    await starting;
    vi.spyOn(Date, "now").mockReturnValue(0);
    setMono(60_000);
    const interval = clock.nowIntervalMs();
    expect(interval.earliestMs).toBeLessThanOrEqual(BASE + 60_000);
    expect(interval.latestMs).toBeGreaterThanOrEqual(BASE + 60_000);
    expect(interval.latestMs - interval.earliestMs).toBeGreaterThan(90);
  });

  it("does not renew the age of cached adapter observations", async () => {
    const {clock, readers, setMono} = setup();
    for (const read of readers) read.mockResolvedValue({earliestMs: BASE, latestMs: BASE, monotonicMs: 0});
    await clock.start();
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(clock.status().oldestSampleAgeMs).toBe(64_000);
    setMono(128_001);
    expect(() => clock.nowMs()).toThrow(ClockUnavailableError);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(clock.status().state).toBe("unavailable");
  });

  it("discards a source whose projected timestamp overflows without poisoning the quorum", async () => {
    const {clock, readers, setMono} = setup();
    readers[0].mockResolvedValue({
      earliestMs: Number.MAX_SAFE_INTEGER,
      latestMs: Number.MAX_SAFE_INTEGER,
      monotonicMs: 0,
    });
    setMono(1000);
    await clock.start();
    expect(clock.nowMs()).toBe(BASE + 1000);
    expect(clock.status().eligibleOperators).toHaveLength(4);
  });

  it("retains continuity evidence across failed rounds and latches disagreement", async () => {
    const {clock, readers, setMono} = setup();
    await clock.start();
    for (const read of readers) read.mockRejectedValueOnce(Error("offline"));
    setMono(64_000);
    await vi.advanceTimersByTimeAsync(64_000);
    for (const read of readers) read.mockResolvedValue({earliestMs: BASE, latestMs: BASE + 1, monotonicMs: 65_000});
    setMono(65_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(() => clock.nowMs()).toThrow("discontinuity");
    expect(clock.status().state).toBe("failed");
    expect(vi.getTimerCount()).toBe(0);
    await expect(clock.start()).rejects.toThrow("discontinuity");
  });

  it.each([Number.NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1])("latches invalid counter %s", async (value) => {
    const {clock, setMono} = setup();
    await clock.start();
    setMono(value);
    expect(() => clock.nowMs()).toThrow("counter");
    setMono(1);
    expect(clock.estimateNowMs()).toBeNull();
    expect(clock.status().state).toBe("failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("latches counter rollback and callback failure", async () => {
    const {clock, setMono} = setup();
    setMono(100);
    await clock.start();
    setMono(99);
    expect(() => clock.nowMs()).toThrow("backwards");
    const broken = setup({
      monotonicNowMs: () => {
        throw Error("counter failed");
      },
    });
    await expect(broken.clock.start()).rejects.toThrow("counter read failed");
    expect(broken.clock.status().state).toBe("failed");
  });

  it.each([
    {earliestMs: Number.NaN, latestMs: BASE, monotonicMs: 0},
    {earliestMs: BASE, latestMs: Infinity, monotonicMs: 0},
    {earliestMs: BASE + 1, latestMs: BASE, monotonicMs: 0},
    {earliestMs: BASE, latestMs: BASE, monotonicMs: 1},
    {earliestMs: BASE, latestMs: BASE + 2001, monotonicMs: 0},
  ])("rejects malformed votes: %j", async (sample) => {
    const {clock, readers} = setup();
    readers[0].mockResolvedValue(sample);
    readers[1].mockResolvedValue(sample);
    await expect(clock.start()).rejects.toThrow("Insufficient");
  });

  it("refuses cached time synchronously when drift consumes the budget", async () => {
    const {clock, readers, setMono} = setup({maxErrorMs: 50});
    await clock.start();
    setMono(61_000);
    expect(() => clock.nowMs()).toThrow(ClockUnavailableError);
    expect(readers[0]).toHaveBeenCalledTimes(1);
  });

  it("rejects duplicate operators and unsafe settings", () => {
    const source = {operatorId: "operator", sample: async () => ({earliestMs: BASE, latestMs: BASE, monotonicMs: 0})};
    expect(() => setup({sources: [source, source, source, {...source, operatorId: " OPERATOR "}]})).toThrow("distinct");
    for (const opts of [
      {minSources: 3},
      {maxFaultySources: -1},
      {maxErrorMs: 1001},
      {maxDriftPpm: Number.NaN},
      {jitterRatio: Infinity},
      {retryIntervalMs: 2 ** 31},
    ]) {
      expect(() => setup(opts)).toThrow();
    }
  });
});

it("SystemClock reads trusted host time synchronously, without startup, timers or sources", () => {
  vi.setSystemTime(BASE);
  const timers = vi.getTimerCount();
  const clock = new SystemClock();
  expect(clock.nowMs()).toBe(BASE);
  expect(clock.estimateNowMs()).toBe(BASE);
  expect(clock.nowIntervalMs()).toEqual({earliestMs: BASE, latestMs: BASE});
  vi.setSystemTime(BASE - 1000);
  expect(clock.nowIntervalMs()).toEqual({earliestMs: BASE - 1000, latestMs: BASE - 1000});
  expect(vi.getTimerCount()).toBe(timers);
});
