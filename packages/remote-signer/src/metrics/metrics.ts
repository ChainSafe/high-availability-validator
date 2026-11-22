import {Counter, Gauge, Histogram, Registry, collectDefaultMetrics} from "prom-client";
import {IHistoryStore, ISlashingStore, SignerMetrics, StoreRead, Version} from "@lodestar/signer";
import {Epoch} from "@lodestar/types";

// Metrics of 06. `signer_history_buffer_entries` is not emitted: the buffer is private to `Signer`.

const DURATION_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];

export interface Metrics {
  registry: Registry;
  /** Every API request by route and HTTP status, sign requests included */
  apiRequestsTotal: Counter<"route" | "status">;
  buildInfo: Gauge<"version">;
  signRequestsTotal: Counter<"type" | "result">;
  signDurationSeconds: Histogram<"type">;
  storeDurationSeconds: Histogram<"op">;
  storeCasConflictsTotal: Counter;
  keysLoaded: Gauge;
  ready: Gauge;
  historySegmentsTotal: Counter<"result">;
  /** The hooks `Signer` reports through */
  signer: SignerMetrics;
}

export function createMetrics(): Metrics {
  const registry = new Registry();
  const registers = [registry];
  // Process metrics: memory, CPU, event loop lag, garbage collection
  collectDefaultMetrics({register: registry});
  return {
    registry,
    apiRequestsTotal: new Counter({
      name: "signer_api_requests_total",
      help: "API requests by route and HTTP status",
      labelNames: ["route", "status"],
      registers,
    }),
    buildInfo: new Gauge({
      name: "signer_build_info",
      help: "Always 1; the version label is the running version",
      labelNames: ["version"],
      registers,
    }),
    signRequestsTotal: new Counter({
      name: "signer_sign_requests_total",
      help: "Sign messages by type and result",
      labelNames: ["type", "result"],
      registers,
    }),
    signDurationSeconds: new Histogram({
      name: "signer_sign_duration_seconds",
      help: "Time to answer a sign message",
      labelNames: ["type"],
      buckets: DURATION_BUCKETS,
      registers,
    }),
    storeDurationSeconds: new Histogram({
      name: "signer_store_duration_seconds",
      help: "Slashing store call time",
      labelNames: ["op"],
      buckets: DURATION_BUCKETS,
      registers,
    }),
    storeCasConflictsTotal: new Counter({
      name: "signer_store_cas_conflicts_total",
      help: "Slashing store writes refused because the record changed",
      registers,
    }),
    keysLoaded: new Gauge({name: "signer_keys_loaded", help: "Keys loaded", registers}),
    ready: new Gauge({name: "signer_ready", help: "1 when the signer is ready", registers}),
    historySegmentsTotal: new Counter({
      name: "signer_history_segments_total",
      help: "History segment writes by result",
      labelNames: ["result"],
      registers,
    }),
    signer: {
      historyDroppedTotal: new Counter({
        name: "signer_history_dropped_total",
        help: "History entries dropped",
        registers,
      }),
      lockKeys: new Gauge({name: "signer_lock_keys", help: "Record keys with a held or queued lock", registers}),
      lockQueueDepth: new Histogram({
        name: "signer_lock_queue_depth",
        help: "Calls ahead for the same key when a call arrives",
        buckets: [0, 1, 2, 4, 8, 16, 32],
        registers,
      }),
      lockWaitSeconds: new Histogram({
        name: "signer_lock_wait_seconds",
        help: "Time a call waits for its key's lock",
        buckets: DURATION_BUCKETS,
        registers,
      }),
    },
  };
}

/** Times every slashing store call and counts refused compare-and-swap writes */
export function instrumentSlashingStore(store: ISlashingStore, metrics: Metrics): ISlashingStore {
  return {
    async get(key: string): Promise<StoreRead> {
      const end = metrics.storeDurationSeconds.startTimer({op: "get"});
      try {
        return await store.get(key);
      } finally {
        end();
      }
    },
    async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
      const end = metrics.storeDurationSeconds.startTimer({op: "put"});
      try {
        const version = await store.put(key, value, expected);
        if (version === null) metrics.storeCasConflictsTotal.inc();
        return version;
      } finally {
        end();
      }
    },
  };
}

/** Counts history segment writes */
export function instrumentHistoryStore(store: IHistoryStore, metrics: Metrics): IHistoryStore {
  return {
    async append(epoch: Epoch, instanceId: string, value: Uint8Array): Promise<string> {
      try {
        const name = await store.append(epoch, instanceId, value);
        metrics.historySegmentsTotal.inc({result: "ok"});
        return name;
      } catch (e) {
        metrics.historySegmentsTotal.inc({result: "error"});
        throw e;
      }
    },
    list: () => store.list(),
    read: (name) => store.read(name),
    remove: (name) => store.remove(name),
  };
}
