import {Epoch, Root} from "@lodestar/types";
import {Logger, toHex} from "@lodestar/utils";
import {
  HISTORY_BUFFER_MAX,
  HISTORY_CLOSE_FLUSH_TIMEOUT_MS,
  HISTORY_FLUSH_INTERVAL_MS,
  HISTORY_PRUNE_INTERVAL_MS,
} from "../constants.js";
import {SignerMetrics} from "../metrics.js";
import {HistoryStore} from "../stores/interface.js";
import {raceTimeout} from "../util/timeout.js";
import {HistoryEntry, encodeSegment, parseSegmentEpoch, segmentName} from "./segment.js";

const MS_PER_DAY = 86_400_000;

export interface HistoryLogOptions {
  store: HistoryStore;
  /** 0 = keep forever */
  retentionDays: number;
  genesisValidatorsRoot: Root;
  /** Current epoch from store time (03c). null if no store time is known yet. */
  currentEpoch: () => Epoch | null;
  /** Duration of one epoch in ms, from the chain config */
  epochDurationMs: number;
  /** Timeout per history store call */
  storeTimeoutMs: number;
  logger: Logger;
  metrics?: SignerMetrics;
  /** 16 hex chars. Default: random per instance. */
  instanceId?: string;
  /** Internal overrides, defaults from 03c */
  flushIntervalMs?: number;
  pruneIntervalMs?: number;
  bufferMax?: number;
  closeFlushTimeoutMs?: number;
}

function randomInstanceId(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(8))).slice(2);
}

/**
 * Append-only signing history (03c). Best effort and off the hot path:
 * `add` is synchronous and never throws; flushes and prunes never reject.
 */
export class HistoryLog {
  readonly instanceId: string;
  private readonly store: HistoryStore;
  private readonly retentionEpochs: number;
  private readonly genesisValidatorsRoot: Root;
  private readonly currentEpoch: () => Epoch | null;
  private readonly storeTimeoutMs: number;
  private readonly logger: Logger;
  private readonly metrics?: SignerMetrics;
  private readonly flushIntervalMs: number;
  private readonly pruneIntervalMs: number;
  private readonly bufferMax: number;
  private readonly closeFlushTimeoutMs: number;

  private buffer: HistoryEntry[] = [];
  private seq = 0;
  private flushing: Promise<void> | null = null;
  private pruning: Promise<void> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private closing: Promise<void> | null = null;

  constructor(opts: HistoryLogOptions) {
    if (!Number.isFinite(opts.retentionDays) || opts.retentionDays < 0) {
      throw Error("retentionDays must be a finite number >= 0");
    }
    this.instanceId = opts.instanceId ?? randomInstanceId();
    if (!/^[0-9a-f]{16}$/.test(this.instanceId)) {
      throw Error("instanceId must be 16 lowercase hex chars");
    }
    this.store = opts.store;
    this.retentionEpochs =
      opts.retentionDays === 0 ? 0 : Math.ceil((opts.retentionDays * MS_PER_DAY) / opts.epochDurationMs);
    this.genesisValidatorsRoot = opts.genesisValidatorsRoot;
    this.currentEpoch = opts.currentEpoch;
    this.storeTimeoutMs = opts.storeTimeoutMs;
    this.logger = opts.logger;
    this.metrics = opts.metrics;
    this.flushIntervalMs = opts.flushIntervalMs ?? HISTORY_FLUSH_INTERVAL_MS;
    this.pruneIntervalMs = opts.pruneIntervalMs ?? HISTORY_PRUNE_INTERVAL_MS;
    this.bufferMax = opts.bufferMax ?? HISTORY_BUFFER_MAX;
    this.closeFlushTimeoutMs = opts.closeFlushTimeoutMs ?? HISTORY_CLOSE_FLUSH_TIMEOUT_MS;
  }

  /** Start the flush timer and, if `retentionDays > 0`, the prune timer */
  start(): void {
    if (this.closed || this.flushTimer !== null) return;
    this.flushTimer = setInterval(() => void this.flush(), this.flushIntervalMs);
    unrefTimer(this.flushTimer);
    if (this.retentionEpochs > 0) {
      this.pruneTimer = setInterval(() => void this.prune(), this.pruneIntervalMs);
      unrefTimer(this.pruneTimer);
    }
  }

  /** Number of buffered entries */
  get size(): number {
    return this.buffer.length;
  }

  /** Buffer one entry. Only for `allow, write` results with a successful `put`. */
  add(entry: HistoryEntry): void {
    if (this.closed) {
      this.logger.debug("History entry after close ignored");
      return;
    }
    this.buffer.push(entry);
    this.trim();
  }

  /** Append the buffer as one segment. Never rejects. Concurrent calls share the in-flight flush. */
  flush(): Promise<void> {
    this.flushing ??= this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** Remove segments older than the retention. Never rejects. */
  prune(): Promise<void> {
    if (this.retentionEpochs === 0) return Promise.resolve();
    this.pruning ??= this.doPrune().finally(() => {
      this.pruning = null;
    });
    return this.pruning;
  }

  /** Stop timers, wait for in-flight work, one final flush. Bounded by the close timeout. Never rejects. */
  close(): Promise<void> {
    this.closing ??= this.doClose();
    return this.closing;
  }

  private async doClose(): Promise<void> {
    this.closed = true;
    if (this.flushTimer !== null) clearInterval(this.flushTimer);
    if (this.pruneTimer !== null) clearInterval(this.pruneTimer);
    this.flushTimer = null;
    this.pruneTimer = null;

    const finalFlush = async (): Promise<void> => {
      await this.flushing;
      await this.flush();
      await this.pruning;
    };
    try {
      await raceTimeout(finalFlush(), this.closeFlushTimeoutMs);
    } catch (e) {
      this.logger.warn("Final history flush timed out", {buffered: this.buffer.length}, asError(e));
    }
    if (this.buffer.length > 0) {
      this.logger.warn("History entries not flushed on close", {count: this.buffer.length});
    }
  }

  private async doFlush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const epoch = this.currentEpoch();
    if (epoch === null) {
      this.logger.debug("History flush skipped, no store time yet");
      return;
    }

    const entries = this.buffer;
    this.buffer = [];
    const name = segmentName(epoch, this.instanceId, this.seq++);
    try {
      await raceTimeout(
        this.store.append(name, encodeSegment(this.genesisValidatorsRoot, entries)),
        this.storeTimeoutMs
      );
      this.logger.debug("History segment appended", {name, entries: entries.length});
    } catch (e) {
      // Keep the entries, merged into the next segment
      this.buffer = entries.concat(this.buffer);
      this.trim();
      this.logger.warn("History append failed, retrying at next flush", {entries: entries.length}, asError(e));
    }
  }

  private async doPrune(): Promise<void> {
    const epoch = this.currentEpoch();
    if (epoch === null) return;
    const minEpoch = epoch - this.retentionEpochs;
    try {
      const expired: string[] = [];
      const iterator = this.store.list()[Symbol.asyncIterator]();
      while (true) {
        const next = await raceTimeout(iterator.next(), this.storeTimeoutMs);
        if (next.done) break;
        const segmentEpoch = parseSegmentEpoch(next.value);
        if (segmentEpoch === null) continue; // not a segment; never removed
        if (segmentEpoch >= minEpoch) break; // names sort by time: everything after is inside the retention
        expired.push(next.value);
      }
      await iterator.return?.();
      for (const name of expired) {
        await raceTimeout(this.store.remove(name), this.storeTimeoutMs);
      }
      if (expired.length > 0) {
        this.logger.debug("History segments pruned", {count: expired.length});
      }
    } catch (e) {
      this.logger.warn("History prune failed", {}, asError(e));
    }
  }

  /** Drop oldest entries above the max */
  private trim(): void {
    const excess = this.buffer.length - this.bufferMax;
    if (excess > 0) {
      this.buffer.splice(0, excess);
      this.metrics?.historyDroppedTotal.inc(excess);
    }
  }
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}
