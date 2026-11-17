/** Minimal counter, compatible with `@lodestar/utils` / prom-client counters */
export interface SignerCounter {
  inc(value?: number): void;
}

/** Minimal gauge, compatible with `@lodestar/utils` / prom-client gauges */
export interface SignerGauge {
  set(value: number): void;
}

/** Minimal histogram, compatible with `@lodestar/utils` / prom-client histograms */
export interface SignerHistogram {
  observe(value: number): void;
}

/** Optional metrics hooks. Only what `Signer` reports. */
export interface SignerMetrics {
  /** `signer_history_dropped_total` (03c) */
  historyDroppedTotal: SignerCounter;
  /** `signer_lock_keys`: record keys with a held or queued slashing lock */
  lockKeys: SignerGauge;
  /** `signer_lock_queue_depth`: calls ahead for the same key when a call arrives, 0 = no wait */
  lockQueueDepth: SignerHistogram;
  /** `signer_lock_wait_seconds`: time a call waits for its key's lock */
  lockWaitSeconds: SignerHistogram;
}

export type HistoryStoreMetrics = Pick<SignerMetrics, "historyDroppedTotal">;
export type KeyedLockMetrics = Pick<SignerMetrics, "lockKeys" | "lockQueueDepth" | "lockWaitSeconds">;
