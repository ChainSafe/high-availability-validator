/** Milliseconds on one qualified elapsed counter and epoch, never a wall clock. */
export type MonotonicNowMs = () => number;

/** Closed interval containing Unix time at the instant of the reading. */
export interface TimeInterval {
  earliestMs: number;
  latestMs: number;
}

/**
 * All reads are synchronous and perform no I/O, including when time is unavailable.
 * The implementation states the trust model: `QuorumClock` measures its interval against independent
 * sources; `SystemClock` asserts a zero-width interval on a trusted host.
 */
export interface Clock {
  /** Point estimate inside `nowIntervalMs()`. Throws when unavailable. */
  nowMs(): number;
  /** Safety reading. Width must not exceed 2000 ms. Throws when unavailable. */
  nowIntervalMs(): TimeInterval;
  /** Non-throwing estimate for diagnostics/retention, not a replacement for a safety reading. */
  estimateNowMs(): number | null;
}

export interface TimeSample extends TimeInterval {
  /** Original measurement instant on the clock's counter. A cache hit must not change this. */
  monotonicMs: number;
}

/**
 * Trusted adapter boundary, not a network wire format. Authenticate and bind every response to its
 * request; include reference error, path asymmetry and time-scale conversion in its interval.
 * NTS-KE alone is not a time sample. Enforce operator polling policies and cancel transport work.
 * Use exactly the same counter/epoch as the clock. Generic HTTPS Date has no accuracy contract.
 */
export interface TimeSource {
  /** Configured administrative failure domain, not a hostname or a remote assertion. */
  operatorId: string;
  sample(signal: AbortSignal): Promise<TimeSample>;
}
