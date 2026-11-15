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
import {asError} from "../util/errors.js";
import {raceTimeout} from "../util/timers.js";
import {HistoryEntry, encodeSegment, groupByEpoch, parseSegmentEpoch, segmentName} from "./segment.js";

const MS_PER_DAY = 86_400_000;

export interface HistoryLogOptions {
  store: HistoryStore;
  /** 0 = keep forever */
  retentionDays: number;
  genesisValidatorsRoot: Root;
  /** Current epoch from store time (03c), used by prune only. null if no store time is known yet. */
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
 * Append-only signing history. Best effort and off the hot path.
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
  /** Latest timer-started flush, awaited by `close`. Never replaced while that flush is running. */
  private flushing: Promise<void> | null = null;
  /** True while an append is in flight. Only one flush runs at a time. */
  private activeFlush = false;
  /** Latest timer-started prune, awaited by `close` */
  private pruning: Promise<void> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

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

  /** Number of buffered entries */
  get size(): number {
    return this.buffer.length;
  }

  /** Start the flush timer and, if `retentionDays > 0`, the prune timer */
  start(): void {
    if (this.closed || this.flushTimer !== null) {
      this.logger.warn("History start ignored, already started or closed");
      return;
    }
    this.flushTimer = setInterval(() => {
      // A tick during a flush must not replace the promise `close` waits on
      if (!this.activeFlush) this.flushing = this.flush();
    }, this.flushIntervalMs);
    if (this.retentionEpochs > 0) {
      this.pruneTimer = setInterval(() => {
        this.pruning = this.prune();
      }, this.pruneIntervalMs);
    }
  }

  /** Buffer one entry. Only for `allow, write` results with a successful `put`. */
  add(entry: HistoryEntry): void {
    if (this.closed) {
      this.logger.debug("History entry after close ignored", {type: entry.type, pubkey: entry.pubkey});
      return;
    }
    this.buffer.push(entry);
    // TODO(mkeil): perhaps trigger a flush here and have the this.trim in the .then in case flush fails or times out
    this.trim();
  }

  /** Stop timers, wait for in-flight work, one final flush. Bounded by the close timeout. Never rejects. */
  async close(): Promise<void> {
    if (this.closed) return;

    if (this.flushTimer !== null) clearInterval(this.flushTimer);
    this.flushTimer = null;
    if (this.pruneTimer !== null) clearInterval(this.pruneTimer);
    this.pruneTimer = null;

    const finalFlush = async (): Promise<void> => {
      await this.flushing;
      this.logger.debug("Active flush successful, flushing remaining entries");
      await this.flush();
      this.logger.debug("Final flush complete, waiting for pruning");
      await this.pruning;
    };
    try {
      await raceTimeout(finalFlush(), this.closeFlushTimeoutMs);
    } catch (e) {
      this.logger.warn("finalFlush error or timeout", {buffered: this.buffer.length}, asError(e));
    }
    if (this.buffer.length > 0) {
      this.logger.warn("History entries not flushed on close", {count: this.buffer.length});
    }

    this.closed = true;
  }

  /**
   * Append the buffer as one segment per epoch (`entryEpoch`), oldest epoch first. Never rejects.
   * Only one flush runs at a time: a call during a flush is skipped.
   */
  private async flush(): Promise<void> {
    if (this.activeFlush || this.buffer.length === 0) {
      this.logger.debug("History flush skipped, already flushing or no entries");
      return;
    }

    this.activeFlush = true;
    // The buffer is not assumed to be in epoch order: group, then write groups in ascending epoch order
    const groups = groupByEpoch(this.buffer);
    this.buffer = [];
    try {
      while (groups.length > 0) {
        const [epoch, entries] = groups[0];
        const name = segmentName(epoch, this.instanceId, this.seq++);
        await raceTimeout(
          this.store.append(name, encodeSegment(this.genesisValidatorsRoot, entries)),
          this.storeTimeoutMs
        );
        groups.shift();
        this.logger.debug("History segment appended", {name, entries: entries.length});
      }
    } catch (e) {
      // Stop at the first failure. Keep the unwritten entries for the next flush.
      const unwritten = groups.flatMap(([, entries]) => entries);
      this.buffer = unwritten.concat(this.buffer);
      this.trim();
      this.logger.warn("History append failed, retrying at next flush", {entries: unwritten.length}, asError(e));
    } finally {
      this.activeFlush = false;
    }
  }

  /** Remove segments older than the retention. Never rejects. */
  private async prune(): Promise<void> {
    if (this.retentionEpochs === 0) return;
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
