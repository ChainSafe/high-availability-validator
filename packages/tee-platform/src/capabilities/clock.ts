import type {Trust} from "./trust.js";

/**
 * Elapsed time only. Wall time is never taken from the platform: the application derives it
 * from authenticated sources (`@lodestar/clock`), which consumes exactly these two members.
 */
export interface PlatformClock {
  /** Milliseconds on one counter and epoch. Never a wall clock. */
  monotonicNowMs(): number;
  /** Verified rate bound of the counter. Undefined: not qualified on this platform. */
  maxDriftPpm?: number;
  trust: Trust;
}
