import {Clock, MonotonicNowMs, TimeInterval, assertTimeInterval, isValidTimeMs} from "../clock.js";
import {SignerError, SignerErrorCode} from "../util/errors.js";

export interface TimeSample extends TimeInterval {
  /** Original measurement instant, on exactly the counter supplied to QuorumClock. Never reset on a cache hit. */
  monotonicMs: number;
}

/**
 * Trusted adapter boundary, not a network wire format. An adapter must authenticate and bind the response
 * to its request, include source error and full possible path asymmetry, and enforce its operator's poll policy.
 * An NTS-KE handshake alone is not a sample. See spec 08 for the NTS adapter contract.
 */
export interface TimeSource {
  /** Configured administrative failure domain, not a hostname or a value supplied by the remote server. */
  operatorId: string;
  sample(signal: AbortSignal): Promise<TimeSample>;
}

export interface QuorumClockOptions {
  sources: readonly TimeSource[];
  /** Must advance during pauses and have a verified rate bound. There is deliberately no platform default. */
  monotonicNowMs: MonotonicNowMs;
  /** Bound on |counter rate / true rate - 1|, including kernel slewing. Must be established by the application. */
  maxDriftPpm: number;
  /** Fixed fault budget; never lowered when sources disappear. Default 1. */
  maxFaultySources?: number;
  /** Minimum distinct operators returning usable samples. Default max(4, 2F+1, F+3). */
  minSources?: number;
  /** Midpoint accuracy target; at most 1000 ms. Default 1000. */
  maxErrorMs?: number;
  /** Maximum original sample age, including adapter caches. Default 128 seconds. */
  maxSampleAgeMs?: number;
  /** Reuse a successful round for this long, subject to age/error limits. Default 64 seconds. */
  refreshIntervalMs?: number;
  /** Deadline per adapter call; also aborts cooperative transports. Default 2000 ms. */
  sourceTimeoutMs?: number;
  /** Backoff after a failed round, to avoid a retry per signing request. Default 1000 ms. */
  retryIntervalMs?: number;
}

type Snapshot = TimeSample & {oldestSampleMs: number};

/**
 * An interval quorum with a conditional <= 1 s midpoint error. No fallback to system/store/HTTP Date time.
 * All honest source intervals must contain UTC and at most F operators may be wrong. No probability is implied.
 * Authentication, source polling and platform counter verification belong to the adapters/application.
 */
export class QuorumClock implements Clock {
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
  private snapshot: Snapshot | null = null;
  private continuitySample: TimeSample | null = null;
  private refreshing: Promise<void> | null = null;
  private lastMonotonicMs = -Infinity;
  private retryAfterMs = -Infinity;
  private fatalError: SignerError | null = null;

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
    if (this.maxErrorMs > 1000 || this.refreshIntervalMs > this.maxSampleAgeMs || this.sourceTimeoutMs > 2 ** 31 - 1) {
      throw new Error("Invalid error budget, refresh interval or timeout");
    }
    // Copy the configuration so later array/object mutations cannot add a second vote for an operator.
    this.sources = opts.sources.map((source, index) => ({operatorId: ids[index], sample: source.sample.bind(source)}));
  }

  async nowMs(): Promise<number> {
    const interval = await this.nowIntervalMs();
    return midpoint(interval);
  }

  estimateNowMs(): number | null {
    try {
      const interval = this.current(this.readMonotonic());
      return interval === null ? null : midpoint(interval);
    } catch {
      return null;
    }
  }

  async nowIntervalMs(): Promise<TimeInterval> {
    const now = this.readMonotonic();
    const current = this.current(now);
    if (current !== null && this.snapshot !== null && now - this.snapshot.monotonicMs < this.refreshIntervalMs) {
      return current;
    }
    await this.refresh();
    const refreshed = this.current(this.readMonotonic());
    if (refreshed === null) throw unavailable("Quorum expired or exceeded its error budget");
    return refreshed;
  }

  /** Prewarm before Signer.init, or refresh on the application's jittered polling schedule. */
  async refresh(): Promise<void> {
    const now = this.readMonotonic();
    if (now < this.retryAfterMs) throw unavailable("Time source retry backoff");
    this.refreshing ??= this.collect().finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;
  }

  private async collect(): Promise<void> {
    try {
      const results = await Promise.allSettled(this.sources.map((source) => this.query(source)));
      const now = this.readMonotonic();
      const samples: TimeSample[] = [];
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        const sample = result.value;
        if (!validSample(sample) || sample.monotonicMs > now || now - sample.monotonicMs > this.maxSampleAgeMs) {
          continue;
        }
        const projected = this.project(sample, now);
        // Uninformative intervals cannot supply a quorum vote.
        if (projected.latestMs - projected.earliestMs > 2 * this.maxErrorMs) continue;
        samples.push({...projected, monotonicMs: sample.monotonicMs});
      }
      if (samples.length < this.minSources) throw unavailable("Insufficient independent time sources");
      const interval = combineTimeIntervals(samples, this.maxFaultySources);
      if (interval.latestMs - interval.earliestMs > 2 * this.maxErrorMs) {
        throw unavailable("Time quorum exceeded its error budget");
      }
      assertTimeInterval(interval);
      // A disjoint round violates the assumed source/counter bounds. Require explicit reconstruction after diagnosis.
      if (this.continuitySample !== null) {
        const previous = this.project(this.continuitySample, now);
        if (interval.earliestMs > previous.latestMs || interval.latestMs < previous.earliestMs) {
          this.fatalError = unavailable("Time quorum discontinuity; reinitialize after checking sources and counter");
          throw this.fatalError;
        }
      }
      this.snapshot = {
        ...interval,
        monotonicMs: now,
        oldestSampleMs: Math.min(...samples.map((sample) => sample.monotonicMs)),
      };
      this.continuitySample = this.snapshot;
    } catch (error) {
      // Keep no serving fallback after a failed round. An estimate must not conceal loss of quorum.
      this.snapshot = null;
      this.retryAfterMs = this.lastMonotonicMs + this.retryIntervalMs;
      if (error instanceof SignerError) throw error;
      throw unavailable("Time quorum refresh failed");
    }
  }

  private query(source: TimeSource): Promise<TimeSample> {
    const controller = new AbortController();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(unavailable("Time source timed out"));
        controller.abort();
      }, this.sourceTimeoutMs);
      Promise.resolve()
        .then(() => source.sample(controller.signal))
        // Copy inside the chain so even a throwing adapter getter reaches the rejection handler.
        .then((sample) => ({...sample}))
        .then(
          (sample) => {
            clearTimeout(timer);
            resolve(sample);
          },
          (error: unknown) => {
            clearTimeout(timer);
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
    // Counter rate is in [1-rho, 1+rho]; invert it to bound actual elapsed, rounding outwards.
    return {
      earliestMs: Math.floor(sample.earliestMs + elapsed / (1 + this.drift)),
      latestMs: Math.ceil(sample.latestMs + elapsed / (1 - this.drift)),
    };
  }

  private readMonotonic(): number {
    if (this.fatalError !== null) throw this.fatalError;
    const now = this.monotonicNowMs();
    if (!Number.isFinite(now) || now < 0 || now < this.lastMonotonicMs) {
      this.snapshot = null;
      this.fatalError = unavailable("Elapsed counter invalid or moved backwards; reinitialize the clock");
      throw this.fatalError;
    }
    this.lastMonotonicMs = now;
    return now;
  }
}

/**
 * Hull of ALL points covered by at least m-F intervals. With <=F wrong inputs, true time is in this set.
 * Do not choose only the narrowest/first component: a faulty interval can split the feasible set.
 * Exported for deterministic verification, not as a replacement for QuorumClock's eligibility checks.
 */
export function combineTimeIntervals(intervals: readonly TimeInterval[], maxFaultySources: number): TimeInterval {
  if (
    !Number.isSafeInteger(maxFaultySources) ||
    maxFaultySources < 0 ||
    intervals.length < 2 * maxFaultySources + 1 ||
    intervals.length - maxFaultySources < 3
  ) {
    throw unavailable("Insufficient intervals for the fault budget");
  }
  for (const interval of intervals) assertTimeInterval(interval);
  const required = intervals.length - maxFaultySources;
  const endpoints = intervals.flatMap((interval) => [interval.earliestMs, interval.latestMs]);
  const supported = endpoints.filter(
    (point) =>
      intervals.filter((interval) => interval.earliestMs <= point && point <= interval.latestMs).length >= required
  );
  if (supported.length === 0) throw unavailable("Independent time sources disagree");
  return {earliestMs: Math.min(...supported), latestMs: Math.max(...supported)};
}

function validSample(sample: TimeSample): boolean {
  return (
    sample !== null &&
    typeof sample === "object" &&
    isValidTimeMs(sample.earliestMs) &&
    isValidTimeMs(sample.latestMs) &&
    sample.earliestMs <= sample.latestMs &&
    Number.isFinite(sample.monotonicMs) &&
    sample.monotonicMs >= 0
  );
}

function midpoint(interval: TimeInterval): number {
  return interval.earliestMs + (interval.latestMs - interval.earliestMs) / 2;
}

function unavailable(message: string): SignerError {
  return new SignerError({code: SignerErrorCode.TIME_UNAVAILABLE}, message);
}

export interface AuthenticatedTimeExchange {
  /** Authenticated server timestamp generated during this request (e.g. NTP transmit timestamp T3). */
  serverTimeMs: number;
  /** Bound on the server timestamp's UTC error, including reference distance, precision and time-scale conversion. */
  serverErrorMs: number;
  sentMonotonicMs: number;
  receivedMonotonicMs: number;
}

/**
 * Conservative interval at receipt: T3-error <= UTC <= T3+error+RTT/(1-rho).
 * Does not assume path symmetry or subtract server processing time. Authenticate/freshness-check first.
 * A generic HTTP Date has no specified serverErrorMs and cannot use this helper to acquire a bound.
 */
export function timeSampleFromExchange(exchange: AuthenticatedTimeExchange, maxDriftPpm: number): TimeSample {
  const {serverTimeMs, serverErrorMs, sentMonotonicMs, receivedMonotonicMs} = exchange;
  const drift = maxDriftPpm / 1_000_000;
  if (
    !isValidTimeMs(serverTimeMs) ||
    !Number.isFinite(serverErrorMs) ||
    serverErrorMs < 0 ||
    !Number.isFinite(sentMonotonicMs) ||
    !Number.isFinite(receivedMonotonicMs) ||
    sentMonotonicMs < 0 ||
    receivedMonotonicMs < sentMonotonicMs ||
    !Number.isFinite(drift) ||
    drift < 0 ||
    drift >= 1
  ) {
    throw unavailable("Invalid authenticated time exchange");
  }
  const sample = {
    earliestMs: Math.floor(serverTimeMs - serverErrorMs),
    latestMs: Math.ceil(serverTimeMs + serverErrorMs + (receivedMonotonicMs - sentMonotonicMs) / (1 - drift)),
    monotonicMs: receivedMonotonicMs,
  };
  assertTimeInterval(sample);
  return sample;
}
