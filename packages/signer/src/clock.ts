import {ChainConfig} from "@lodestar/config";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {Epoch, Root, Slot} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {DEFAULT_STORE_TIMEOUT_MS, TIME_SAMPLE_MAX_AGE_MS} from "./constants.js";
import {verifyMeta} from "./slashingStore/init.js";
import {ISlashingStore} from "./slashingStore/interface.js";
import {SlashingStore} from "./slashingStore/slashingStore.js";
import {SignerError, SignerErrorCode} from "./util/errors.js";

/** Monotonic milliseconds, e.g. `performance.now()`. Never wall-clock. */
export type MonotonicNowMs = () => number;

/** Closed interval containing Unix time at the instant of the reading. */
export interface TimeInterval {
  earliestMs: number;
  latestMs: number;
}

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

/**
 * Where `Signer` gets time (08). The application selects the implementation per platform.
 * Bounded clocks additionally constrain Slashable signing; the store's own time bound still applies (03).
 */
export interface Clock {
  /**
   * Unix ms, for slot guards (02). May refresh its source.
   * Rejects if no trustworthy time is available; reject with a `SignerError`, anything else becomes `INTERNAL`.
   */
  nowMs(): Promise<number>;
  /** Optional bounded reading, width <= 2000 ms. Rejects when its accuracy contract cannot be met. */
  nowIntervalMs?(): Promise<TimeInterval>;
  /**
   * Best estimate without I/O. null if none is available; bounded clocks also return null when unusable.
   * Not a safety input: fork range check (02) and history retention (03c) only.
   */
  estimateNowMs(): number | null;
  /** `Signer` reports the `serverTimeMs` of every slashing store read. Optional. */
  onStoreTime?(serverTimeMs: number): void;
}

/**
 * System clock (08: `none`, embedded, `mock`). Trusts the machine and its operator's NTP.
 * Not for a TEE: there the system clock is set by the host.
 */
export class SystemClock implements Clock {
  async nowMs(): Promise<number> {
    return Date.now();
  }

  estimateNowMs(): number {
    return Date.now();
  }
}

export interface StoreClockOptions {
  /** The slashing store given to `Signer`. Read (`meta`) only to refresh the time sample. */
  store: ISlashingStore;
  /** The `meta` read by a refresh is checked against it, as in `Signer.init` */
  genesisValidatorsRoot: Root;
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  logger: Logger;
  /**
   * Whether the platform's elapsed counter is trusted (08 "Design"). Default true.
   * false (SEV-SNP without Secure TSC): no elapsed term; `nowMs()` reads the store on every call.
   */
  trustElapsed?: boolean;
  /** Optional, internal test seam. Default `performance.now`. */
  monotonicNowMs?: MonotonicNowMs;
  /** Default `TIME_SAMPLE_MAX_AGE_MS` */
  maxSampleAgeMs?: number;
}

/**
 * Store time (08): latest store time sample + monotonic time elapsed since it.
 * Wall-clock time comes only from store `serverTimeMs`, never from the local clock.
 * This is a single-source estimate, without an accuracy bound. Source error and counter drift can advance it.
 */
export class StoreClock implements Clock {
  private readonly store: SlashingStore;
  private readonly genesisValidatorsRoot: Root;
  private readonly logger: Logger;
  private readonly trustElapsed: boolean;
  private readonly monotonicNowMs: MonotonicNowMs;
  private readonly maxSampleAgeMs: number;
  private sample: {serverTimeMs: number; monotonicMs: number} | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(opts: StoreClockOptions) {
    this.logger = opts.logger;
    this.genesisValidatorsRoot = opts.genesisValidatorsRoot;
    this.trustElapsed = opts.trustElapsed ?? true;
    this.monotonicNowMs = opts.monotonicNowMs ?? (() => performance.now());
    this.maxSampleAgeMs = opts.maxSampleAgeMs ?? TIME_SAMPLE_MAX_AGE_MS;
    const timeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (!Number.isFinite(this.maxSampleAgeMs) || this.maxSampleAgeMs < 0) {
      throw new Error("maxSampleAgeMs must be finite and non-negative");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("storeTimeoutMs must be finite and positive");
    }
    // Timeout, error mapping to STORE_UNAVAILABLE and server time validation come from the wrapper
    // Publish a refresh sample only after meta validation succeeds.
    this.store = new SlashingStore(opts.store, timeoutMs, opts.logger);
  }

  /** Record a store time sample, taken when the store response arrived */
  onStoreTime(serverTimeMs: number): void {
    const monotonicMs = this.monotonicNowMs();
    if (!isValidTimeMs(serverTimeMs) || !Number.isFinite(monotonicMs)) {
      this.sample = null;
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Invalid store time sample");
    }
    this.sample = {serverTimeMs, monotonicMs};
  }

  /** From the latest sample regardless of its age. null before the first sample. */
  estimateNowMs(): number | null {
    if (this.sample === null) return null;
    if (!this.trustElapsed) return this.sample.serverTimeMs;
    return this.estimate(Infinity);
  }

  /**
   * Elapsed trusted: estimate from a sample no older than the max age, refreshed through the store if needed.
   * Elapsed not trusted: the raw sample of a store read made for this call
   * (or of a read already in flight). This has no bounded freshness without a trusted counter.
   * Refresh failure → STORE_UNAVAILABLE, or STORE_CORRUPTED if `meta` is unparseable.
   */
  async nowMs(): Promise<number> {
    if (this.trustElapsed) {
      const fresh = this.freshEstimate();
      if (fresh !== null) return fresh;
      this.logger.debug("Store time sample stale, refreshing");
    }

    // Concurrent callers share one refresh
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null;
    });
    await this.refreshing;

    const refreshed = this.trustElapsed ? this.freshEstimate() : (this.sample?.serverTimeMs ?? null);
    if (refreshed === null) {
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store time refresh gave no sample");
    }
    return refreshed;
  }

  /** Read `meta`: the read gives the sample, and the store is checked to still be the one for this network */
  private async refresh(): Promise<void> {
    try {
      this.onStoreTime(await verifyMeta(this.store, this.genesisValidatorsRoot));
    } catch (e) {
      // Absent or mismatching `meta` (INTERNAL at init) is a store failure once the signer is running
      if (e instanceof SignerError && e.code === SignerErrorCode.INTERNAL) {
        throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, e.message);
      }
      throw e;
    }
  }

  private freshEstimate(): number | null {
    return this.estimate(this.maxSampleAgeMs);
  }

  private estimate(maxAgeMs: number): number | null {
    if (this.sample === null) return null;
    const ageMs = this.monotonicNowMs() - this.sample.monotonicMs;
    if (!Number.isFinite(ageMs) || ageMs < 0) {
      this.sample = null;
      return null;
    }
    const timeMs = this.sample.serverTimeMs + ageMs;
    return ageMs > maxAgeMs || !isValidTimeMs(timeMs) ? null : timeMs;
  }
}

/** Unix milliseconds in the range that can be represented without losing whole milliseconds. */
export function isValidTimeMs(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

/** Validate the bounded-clock contract at the signing boundary, including the one-second error budget. */
export function assertTimeInterval(interval: TimeInterval): void {
  if (
    !interval ||
    !isValidTimeMs(interval.earliestMs) ||
    !isValidTimeMs(interval.latestMs) ||
    interval.earliestMs > interval.latestMs ||
    interval.latestMs - interval.earliestMs > 2000
  ) {
    throw new SignerError({code: SignerErrorCode.TIME_UNAVAILABLE}, "Clock returned an invalid time interval");
  }
}
