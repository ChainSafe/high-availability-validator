import {Clock, TimeInterval} from "./types.js";

/**
 * Host wall clock for a trusted platform: a known operator and OS, no TEE, time synchronized by the host.
 * No I/O, no startup and no external sources. The zero-width interval is the operator's assertion, not a
 * measurement; monitor host synchronization outside this class. Do not use where the host is untrusted.
 */
export class SystemClock implements Clock {
  nowMs(): number {
    return Date.now();
  }

  nowIntervalMs(): TimeInterval {
    const nowMs = Date.now();
    return {earliestMs: nowMs, latestMs: nowMs};
  }

  estimateNowMs(): number {
    return Date.now();
  }
}
