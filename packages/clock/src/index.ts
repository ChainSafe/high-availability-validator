export {ClockUnavailableError} from "./errors.js";
export {type AuthenticatedTimeExchange, assertTimeInterval, isValidTimeMs, timeSampleFromExchange} from "./interval.js";
export {AEAD_AES_SIV_CMAC_256, assertAesSivCmac256} from "./nts/aead.js";
export {
  type NtsAssociation,
  type NtsKeyExchangeOptions,
  type NtsTlsOptions,
  ntsKeyExchange,
} from "./nts/keyExchange.js";
export {
  NTS_ERA_PIVOT_UNIX_MS,
  NtsTimeSource,
  type NtsTimeSourceOptions,
  type NtsTimeSourceStatus,
} from "./nts/ntsTimeSource.js";
export {NTP_PORT, NTS_KE_PORT, NtsKeError} from "./nts/records.js";
export {
  type DatagramSocket,
  NodeNtsTransport,
  type NodeNtsTransportOptions,
  type NtsTransport,
} from "./nts/transport.js";
export {QuorumClock, type QuorumClockOptions, type QuorumClockStatus} from "./quorumClock.js";
export {SystemClock} from "./systemClock.js";
export type {Clock, MonotonicNowMs, TimeInterval, TimeSample, TimeSource} from "./types.js";
