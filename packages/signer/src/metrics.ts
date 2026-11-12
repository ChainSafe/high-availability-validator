/** Minimal counter, compatible with `@lodestar/utils` / prom-client counters */
export interface SignerCounter {
  inc(value?: number): void;
}

/** Optional metrics hooks. Only what `SignerCore` reports. */
export interface SignerMetrics {
  /** `signer_history_dropped_total` (03c) */
  historyDroppedTotal: SignerCounter;
}
