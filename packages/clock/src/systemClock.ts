import {Clock} from "./types.js";

/** Unbounded system time. Only for an explicitly trusted, synchronized host; no accuracy claim. */
export class SystemClock implements Clock {
  nowMs(): number {
    return Date.now();
  }

  estimateNowMs(): number {
    return Date.now();
  }
}
