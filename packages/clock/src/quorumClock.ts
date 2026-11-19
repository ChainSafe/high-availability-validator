import {ClockUnavailableError} from "./errors.js";
import {assertTimeInterval, combineTimeIntervals, midpoint, validSample} from "./interval.js";
import {BoundedClock, MonotonicNowMs, TimeInterval, TimeSample, TimeSource} from "./types.js";

export interface QuorumClockOptions {
  sources: readonly TimeSource[];
  /** Must have a verified rate bound and account for relevant pauses. No platform default. */
  monotonicNowMs: MonotonicNowMs;
  /** Bound on |counter rate / true rate - 1|, including kernel slewing. No default. */
  maxDriftPpm: number;
  /** Fixed fault budget; never reduced on outages. Default 1. */
  maxFaultySources?: number;
  /** Default max(4, 2F+1, F+3). */
  minSources?: number;
  /** Midpoint accuracy target, configurable only downwards from 1000 ms. */
  maxErrorMs?: number;
  /** Includes original age of cached adapter samples. Default 128 seconds. */
  maxSampleAgeMs?: number;
  /** Delay after a successful round, before jitter. Default 64 seconds. */
  refreshIntervalMs?: number;
  /** Per adapter deadline. Establish cold NTS associations separately. Default 2000 ms. */
  sourceTimeoutMs?: number;
  /** Delay after a failed background round, before jitter. Default 1000 ms. */
  retryIntervalMs?: number;
  /** Add up to this fraction to polling delays. Default 0.1. Adapters still enforce provider policy. */
  jitterRatio?: number;
}

export interface QuorumClockStatus {
  state: "idle" | "syncing" | "ready" | "unavailable" | "failed" | "closed";
  interval: TimeInterval | null;
  oldestSampleAgeMs: number | null;
  /** Eligible observations in the serving round, including any tolerated faulty observation. */
  eligibleOperators: string[];
  lastError: string | null;
}

type Snapshot = TimeSample & {oldestSampleMs: number; eligibleOperators: string[]};
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Conditional <=1 s time, synchronized at startup and in the background. Reads never perform I/O.
 * At most F operators may be wrong; honest intervals must contain UTC and the elapsed counter must
 * meet its stated rate/continuity bounds. A startup calibration cannot secure a host-controlled counter.
 * The application owns this clock's lifecycle and the source transports. No persisted samples or fallback.
 */
export class QuorumClock implements BoundedClock {
  private readonly sources: readonly TimeSource[];
  private readonly monotonicNowMs: MonotonicNowMs;
  private readonly drift: number;
  private readonly maxFaultySources: number;
  private readonly minSources: number;
  private readonly maxErrorMs: number;
  private readonly maxSampleAgeMs: number;
  private readonly refreshIntervalMs: number;
  private readonly sourceTimeoutMs: number;
  private readonly retryIntervalMs: number;
  private readonly jitterRatio: number;
  private snapshot: Snapshot | null = null;
  private continuitySample: TimeSample | null = null;
  private lastMonotonicMs = -Infinity;
  private fatalError: ClockUnavailableError | null = null;
  private lastError: ClockUnavailableError | null = null;
  private running = false;
  private closed = false;
  private starting: Promise<void> | null = null;
  private refreshing: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly controllers = new Set<AbortController>();
  /** A non-cooperative timed-out adapter stays quarantined until its original promise settles. */
  private readonly busySources = new Set<TimeSource>();

  constructor(opts: QuorumClockOptions) {
    this.monotonicNowMs = opts.monotonicNowMs;
    this.drift = opts.maxDriftPpm / 1_000_000;
    this.maxFaultySources = opts.maxFaultySources ?? 1;
    this.minSources = opts.minSources ?? Math.max(4, 2 * this.maxFaultySources + 1, this.maxFaultySources + 3);
    this.maxErrorMs = opts.maxErrorMs ?? 1000;
    this.maxSampleAgeMs = opts.maxSampleAgeMs ?? 128_000;
    this.refreshIntervalMs = opts.refreshIntervalMs ?? 64_000;
    this.sourceTimeoutMs = opts.sourceTimeoutMs ?? 2000;
    this.retryIntervalMs = opts.retryIntervalMs ?? 1000;
    this.jitterRatio = opts.jitterRatio ?? 0.1;
    if (!Number.isFinite(this.drift) || this.drift < 0 || this.drift >= 1) {
      throw new Error("maxDriftPpm must be finite and in [0, 1000000)");
    }
    if (
      !Number.isSafeInteger(this.maxFaultySources) ||
      this.maxFaultySources < 0 ||
      !Number.isSafeInteger(this.minSources) ||
      this.minSources < 2 * this.maxFaultySources + 1 ||
      this.minSources - this.maxFaultySources < 3 ||
      opts.sources.length < this.minSources ||
      opts.sources.length > 16
    ) {
      throw new Error("Require 3 agreeing operators, an honest majority, and minSources <= source count <= 16");
    }
    const ids = opts.sources.map((source) => source.operatorId.trim().toLowerCase());
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
      throw new Error("Time sources must have distinct non-empty operator IDs");
    }
    for (const value of [
      this.maxErrorMs,
      this.maxSampleAgeMs,
      this.refreshIntervalMs,
      this.sourceTimeoutMs,
      this.retryIntervalMs,
    ]) {
      if (!Number.isFinite(value) || value <= 0) throw new Error("Clock limits must be finite and positive");
    }
    if (
      !Number.isFinite(this.jitterRatio) ||
      this.jitterRatio < 0 ||
      this.jitterRatio > 1 ||
      this.maxErrorMs > 1000 ||
      this.refreshIntervalMs > this.maxSampleAgeMs ||
      this.sourceTimeoutMs > MAX_TIMER_MS ||
      Math.max(this.refreshIntervalMs, this.retryIntervalMs) * (1 + this.jitterRatio) > MAX_TIMER_MS
    ) {
      throw new Error("Invalid error budget, refresh interval, jitter or timer limit");
    }
    this.sources = opts.sources.map((source, index) => ({operatorId: ids[index], sample: source.sample.bind(source)}));
  }

  /** Establish time before readiness, then poll in the background. Failed startup can be retried explicitly. */
  start(): Promise<void> {
    if (this.closed) return Promise.reject(new ClockUnavailableError("Clock is closed"));
    if (this.starting !== null) return this.starting;
    if (this.running) {
      try {
        this.nowIntervalMs();
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    }
    this.running = true;
    this.starting = this.synchronize()
      .catch((error: unknown) => {
        this.running = false;
        this.clearTimer();
        throw error;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  nowMs(): number {
    return midpoint(this.nowIntervalMs());
  }

  nowIntervalMs(): TimeInterval {
    this.assertRunning();
    const interval = this.current(this.readMonotonic());
    if (interval === null) throw new ClockUnavailableError("No fresh time quorum within the error budget");
    return interval;
  }

  estimateNowMs(): number | null {
    try {
      return this.nowMs();
    } catch {
      return null;
    }
  }

  status(): QuorumClockStatus {
    let interval: TimeInterval | null = null;
    let age: number | null = null;
    try {
      this.assertRunning();
      const now = this.readMonotonic();
      interval = this.current(now);
      if (interval !== null && this.snapshot !== null) age = now - this.snapshot.oldestSampleMs;
    } catch {
      // Status must remain readable before startup, after shutdown and after fatal clock faults.
    }
    return {
      state: this.closed
        ? "closed"
        : this.fatalError !== null
          ? "failed"
          : interval !== null
            ? "ready"
            : this.refreshing !== null
              ? "syncing"
              : this.lastError !== null || this.running
                ? "unavailable"
                : "idle",
      interval,
      oldestSampleAgeMs: age,
      eligibleOperators: interval === null ? [] : [...(this.snapshot?.eligibleOperators ?? [])],
      lastError: this.lastError?.message ?? null,
    };
  }

  /** Invalidate immediately, cancel timers/queries and prevent late results from publishing. Terminal and idempotent. */
  async close(): Promise<void> {
    this.closed = true;
    this.running = false;
    this.snapshot = null;
    this.clearTimer();
    for (const controller of this.controllers) controller.abort();
    await this.refreshing?.catch(() => {});
  }

  private synchronize(): Promise<void> {
    if (this.refreshing !== null) return this.refreshing;
    this.clearTimer();
    this.refreshing = Promise.resolve()
      .then(() => this.collect())
      .catch((error: unknown) => {
        this.snapshot = null;
        this.lastError =
          this.fatalError ??
          (error instanceof ClockUnavailableError ? error : new ClockUnavailableError("Time quorum refresh failed"));
        throw this.lastError;
      })
      .finally(() => {
        this.refreshing = null;
        this.schedule();
      });
    return this.refreshing;
  }

  private schedule(): void {
    if (!this.running || this.closed || this.fatalError !== null) return;
    const intervalMs = this.snapshot === null ? this.retryIntervalMs : this.refreshIntervalMs;
    const delayMs = Math.ceil(intervalMs * (1 + this.jitterRatio * Math.random()));
    this.timer = setTimeout(() => {
      this.timer = null;
      // Failure is reflected in synchronous reads/status; the next retry is scheduled in finally.
      void this.synchronize().catch(() => {});
    }, delayMs);
    this.timer.unref();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private async collect(): Promise<void> {
    this.assertRunning();
    const sent = this.readMonotonic();
    const results = await Promise.allSettled(this.sources.map((source) => this.query(source, sent)));
    this.assertRunning();
    const now = this.readMonotonic();
    const samples: TimeSample[] = [];
    const operators: string[] = [];
    for (const [index, result] of results.entries()) {
      if (result.status !== "fulfilled") continue;
      const sample = result.value;
      if (!validSample(sample) || sample.monotonicMs > now || now - sample.monotonicMs > this.maxSampleAgeMs) continue;
      const projected = this.project(sample, now);
      if (projected.latestMs - projected.earliestMs > 2 * this.maxErrorMs) continue;
      try {
        assertTimeInterval(projected);
      } catch {
        // A malformed/overflowing observation must not poison the other operators' quorum.
        continue;
      }
      samples.push({...projected, monotonicMs: sample.monotonicMs});
      operators.push(this.sources[index].operatorId);
    }
    if (samples.length < this.minSources) throw new ClockUnavailableError("Insufficient independent time sources");
    const interval = combineTimeIntervals(samples, this.maxFaultySources);
    if (interval.latestMs - interval.earliestMs > 2 * this.maxErrorMs)
      throw new ClockUnavailableError("Time quorum exceeded its error budget");
    assertTimeInterval(interval);
    if (this.continuitySample !== null) {
      const previous = this.project(this.continuitySample, now);
      if (interval.earliestMs > previous.latestMs || interval.latestMs < previous.earliestMs) {
        throw this.fail("Time quorum discontinuity; reconstruct after checking sources and counter");
      }
    }
    this.snapshot = {
      ...interval,
      monotonicMs: now,
      oldestSampleMs: Math.min(...samples.map((sample) => sample.monotonicMs)),
      eligibleOperators: operators,
    };
    this.continuitySample = this.snapshot;
    this.lastError = null;
  }

  private query(source: TimeSource, sent: number): Promise<TimeSample> {
    if (this.busySources.has(source))
      return Promise.reject(new ClockUnavailableError("Previous source query still pending"));
    this.busySources.add(source);
    const controller = new AbortController();
    this.controllers.add(controller);
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", abort);
        this.controllers.delete(controller);
      };
      const abort = (): void => {
        cleanup();
        reject(new ClockUnavailableError("Time source query aborted"));
      };
      const timer = setTimeout(() => controller.abort(), this.sourceTimeoutMs);
      controller.signal.addEventListener("abort", abort, {once: true});
      Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted();
          return source.sample(controller.signal);
        })
        .then((sample) => {
          controller.signal.throwIfAborted();
          // Check elapsed time as well: an event-loop pause may delay the timeout callback.
          if (this.readMonotonic() - sent > this.sourceTimeoutMs)
            throw new ClockUnavailableError("Time source deadline exceeded");
          return {...sample}; // Throwing adapter accessors must reject the chain too.
        })
        .then(
          (sample) => {
            this.busySources.delete(source);
            cleanup();
            resolve(sample);
          },
          (error: unknown) => {
            this.busySources.delete(source);
            cleanup();
            reject(error);
          }
        );
    });
  }

  private current(now: number): TimeInterval | null {
    if (this.snapshot === null || now - this.snapshot.oldestSampleMs > this.maxSampleAgeMs) return null;
    const interval = this.project(this.snapshot, now);
    if (interval.latestMs - interval.earliestMs > 2 * this.maxErrorMs) return null;
    assertTimeInterval(interval);
    return interval;
  }

  private project(sample: TimeSample, now: number): TimeInterval {
    const elapsed = now - sample.monotonicMs;
    return {
      earliestMs: Math.floor(sample.earliestMs + elapsed / (1 + this.drift)),
      latestMs: Math.ceil(sample.latestMs + elapsed / (1 - this.drift)),
    };
  }

  private assertRunning(): void {
    if (this.closed) throw new ClockUnavailableError("Clock is closed");
    if (this.fatalError !== null) throw this.fatalError;
    if (!this.running) throw new ClockUnavailableError("Clock has not started");
  }

  private readMonotonic(): number {
    if (this.fatalError !== null) throw this.fatalError;
    let now: number;
    try {
      now = this.monotonicNowMs();
    } catch {
      throw this.fail("Elapsed counter read failed; reconstruct the clock");
    }
    if (!Number.isFinite(now) || now < 0 || now > Number.MAX_SAFE_INTEGER || now < this.lastMonotonicMs) {
      throw this.fail("Elapsed counter invalid or moved backwards; reconstruct the clock");
    }
    this.lastMonotonicMs = now;
    return now;
  }

  private fail(message: string): ClockUnavailableError {
    this.fatalError ??= new ClockUnavailableError(message);
    this.lastError = this.fatalError;
    this.snapshot = null;
    this.clearTimer();
    for (const controller of this.controllers) controller.abort();
    return this.fatalError;
  }
}
