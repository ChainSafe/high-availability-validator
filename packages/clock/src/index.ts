export {ClockUnavailableError} from "./errors.js";
export {type AuthenticatedTimeExchange, assertTimeInterval, isValidTimeMs, timeSampleFromExchange} from "./interval.js";
export {QuorumClock, type QuorumClockOptions, type QuorumClockStatus} from "./quorumClock.js";
export {SystemClock} from "./systemClock.js";
export type {Clock, MonotonicNowMs, TimeInterval, TimeSample, TimeSource} from "./types.js";
