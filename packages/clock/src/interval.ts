import {ClockUnavailableError} from "./errors.js";
import {TimeInterval, TimeSample} from "./types.js";

/** Milliseconds in the range representable without losing whole milliseconds. */
export function isValidTimeMs(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

export function assertTimeInterval(interval: TimeInterval): void {
  if (
    !interval ||
    !isValidTimeMs(interval.earliestMs) ||
    !isValidTimeMs(interval.latestMs) ||
    interval.earliestMs > interval.latestMs ||
    interval.latestMs - interval.earliestMs > 2000
  ) {
    throw new ClockUnavailableError("Clock returned an invalid time interval");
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

export function validSample(sample: TimeSample): boolean {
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

export function midpoint(interval: TimeInterval): number {
  return interval.earliestMs + (interval.latestMs - interval.earliestMs) / 2;
}

function unavailable(message: string): ClockUnavailableError {
  return new ClockUnavailableError(message);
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
