import {ChainConfig} from "@lodestar/config";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {Epoch, Slot} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {TIME_SAMPLE_MAX_AGE_MS} from "./constants.js";
import {SignerError, SignerErrorCode, asError} from "./util/errors.js";

/** Monotonic milliseconds, e.g. `performance.now()`. Never wall-clock. */
export type MonotonicNowMs = () => number;

/**
 * Slot and epoch timing from the network config.
 * Mirrors Lodestar 1.50.1 `computeTimeAtSlot` / `getCurrentSlot` (uniform `SLOT_DURATION_MS`).
 */
export class SlotTime {
  private readonly genesisTimeMs: number;
  private readonly slotDurationMs: number;

  constructor(genesisTime: number, chainConfig: Pick<ChainConfig, "SLOT_DURATION_MS">) {
    this.genesisTimeMs = genesisTime * 1000;
    this.slotDurationMs = chainConfig.SLOT_DURATION_MS;
  }

  /** Start time of `slot`, unix ms */
  slotStartTimeMs(slot: Slot): number {
    return this.genesisTimeMs + slot * this.slotDurationMs;
  }

  /** Slot containing `timeMs`. Negative before genesis. */
  slotAtTimeMs(timeMs: number): Slot {
    return Math.floor((timeMs - this.genesisTimeMs) / this.slotDurationMs);
  }

  /** Epoch containing `timeMs`. Negative before genesis. */
  epochAtTimeMs(timeMs: number): Epoch {
    return Math.floor(this.slotAtTimeMs(timeMs) / SLOTS_PER_EPOCH);
  }

  /** Duration of one epoch, ms */
  get epochDurationMs(): number {
    return this.slotDurationMs * SLOTS_PER_EPOCH;
  }
}

export interface StoreClockOptions {
  logger: Logger;
  /** Reads the store once so that a new time sample is recorded. Rejects on failure. */
  refresh: () => Promise<void>;
  /** Optional, internal test seam. Default `performance.now`. */
  monotonicNowMs?: MonotonicNowMs;
  /** Default `TIME_SAMPLE_MAX_AGE_MS` */
  maxSampleAgeMs?: number;
}

/**
 * `now` for slot guards (02): latest store time sample + monotonic time elapsed since it.
 * Wall-clock time comes only from store `serverTimeMs`, never from the local clock.
 */
export class StoreClock {
  private readonly logger: Logger;
  private readonly refreshFn: () => Promise<void>;
  private readonly monotonicNowMs: MonotonicNowMs;
  private readonly maxSampleAgeMs: number;
  private sample: {serverTimeMs: number; monotonicMs: number} | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(opts: StoreClockOptions) {
    this.logger = opts.logger;
    this.refreshFn = opts.refresh;
    this.monotonicNowMs = opts.monotonicNowMs ?? (() => performance.now());
    this.maxSampleAgeMs = opts.maxSampleAgeMs ?? TIME_SAMPLE_MAX_AGE_MS;
  }

  /** Record a store time sample, taken when the store response arrived */
  recordSample(serverTimeMs: number): void {
    this.sample = {serverTimeMs, monotonicMs: this.monotonicNowMs()};
  }

  /** Estimate from the latest sample regardless of its age. null before the first sample. */
  estimateNowMs(): number | null {
    if (this.sample === null) return null;
    return this.sample.serverTimeMs + (this.monotonicNowMs() - this.sample.monotonicMs);
  }

  /**
   * Current time estimate from a sample no older than the max age.
   * Refreshes the sample through the store if needed; refresh failure → STORE_UNAVAILABLE,
   * or STORE_CORRUPTED if the refresh found an unparseable record.
   */
  async nowMs(): Promise<number> {
    const fresh = this.freshEstimate();
    if (fresh !== null) return fresh;

    this.logger.debug("Store time sample stale, refreshing");
    try {
      // Concurrent callers share one refresh
      this.refreshing ??= this.refreshFn().finally(() => {
        this.refreshing = null;
      });
      await this.refreshing;
    } catch (e) {
      this.logger.warn("Store time refresh failed", {}, asError(e));
      if (
        e instanceof SignerError &&
        (e.code === SignerErrorCode.STORE_UNAVAILABLE || e.code === SignerErrorCode.STORE_CORRUPTED)
      ) {
        throw e;
      }
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store time refresh failed", {cause: e});
    }

    const refreshed = this.freshEstimate();
    if (refreshed === null) {
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store time refresh gave no sample");
    }
    return refreshed;
  }

  private freshEstimate(): number | null {
    if (this.sample === null) return null;
    const ageMs = this.monotonicNowMs() - this.sample.monotonicMs;
    if (ageMs > this.maxSampleAgeMs) return null;
    return this.sample.serverTimeMs + ageMs;
  }
}
