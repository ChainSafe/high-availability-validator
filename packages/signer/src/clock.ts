import {Clock, MonotonicNowMs, TimeInterval, isValidTimeMs} from "@lodestar/clock";
import {ChainConfig} from "@lodestar/config";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {Epoch, Root, Slot} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {DEFAULT_STORE_TIMEOUT_MS, TIME_SAMPLE_MAX_AGE_MS} from "./constants.js";
import {verifyMeta} from "./slashingStore/init.js";
import {ISlashingStore, StoreRead} from "./slashingStore/interface.js";
import {SlashingStore} from "./slashingStore/slashingStore.js";
import {SignerError, SignerErrorCode} from "./util/errors.js";

export {type Clock, type MonotonicNowMs, SystemClock, type TimeInterval} from "@lodestar/clock";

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
  store: ISlashingStore;
  genesisValidatorsRoot: Root;
  storeTimeoutMs?: number;
  logger: Logger;
  /** false is unsupported: synchronous cached reads require a trusted elapsed counter. */
  trustElapsed?: boolean;
  /** Legacy host-trusted mode only; bounded time requires QuorumClock and an explicitly qualified counter. */
  monotonicNowMs?: MonotonicNowMs;
  maxSampleAgeMs?: number;
  /** Background polling after startup. Default half the maximum sample age. */
  refreshIntervalMs?: number;
}

/**
 * Single-source store time, without an accuracy bound: its zero-width interval is an assertion that
 * the store's clock and the elapsed counter are trusted. Store-specific code stays in the signer.
 * Reads are synchronous and never refresh. start()/refresh() perform I/O outside signing requests.
 * The application owns the lifecycle: start() for background polling, close() after the signer.
 * Use SystemClock on a trusted host; inject QuorumClock for the conditional ±1 s guarantee.
 */
export class StoreClock implements Clock {
  private readonly store: SlashingStore;
  private readonly genesisValidatorsRoot: Root;
  private readonly monotonicNowMs: MonotonicNowMs;
  private readonly maxSampleAgeMs: number;
  private readonly refreshIntervalMs: number;
  private sample: {serverTimeMs: number; monotonicMs: number} | null = null;
  private refreshing: Promise<void> | null = null;
  private starting: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private closed = false;
  private lastError: unknown = null;

  constructor(opts: StoreClockOptions) {
    if (opts.trustElapsed === false) throw new Error("Synchronous StoreClock requires a trusted elapsed counter");
    this.genesisValidatorsRoot = opts.genesisValidatorsRoot;
    this.monotonicNowMs = opts.monotonicNowMs ?? (() => performance.now());
    this.maxSampleAgeMs = opts.maxSampleAgeMs ?? TIME_SAMPLE_MAX_AGE_MS;
    this.refreshIntervalMs = opts.refreshIntervalMs ?? this.maxSampleAgeMs / 2;
    const timeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (!Number.isFinite(this.maxSampleAgeMs) || this.maxSampleAgeMs <= 0)
      throw new Error("maxSampleAgeMs must be finite and positive");
    if (
      !Number.isFinite(this.refreshIntervalMs) ||
      this.refreshIntervalMs <= 0 ||
      this.refreshIntervalMs > this.maxSampleAgeMs ||
      this.refreshIntervalMs > 2 ** 31 - 1
    )
      throw new Error("Invalid refreshIntervalMs");
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2 ** 31 - 1)
      throw new Error("Invalid storeTimeoutMs");
    // Do not accumulate raw store requests if a timed-out operation ignores cancellation.
    let pending: Promise<StoreRead> | null = null;
    const store: ISlashingStore = {
      get: (key) => {
        if (pending !== null) return Promise.reject(Error("Previous clock read still pending"));
        const result = Promise.resolve().then(() => opts.store.get(key));
        pending = result;
        const clear = (): void => {
          pending = null;
        };
        void result.then(clear, clear);
        return result;
      },
      put: (...args) => opts.store.put(...args),
    };
    this.store = new SlashingStore(store, timeoutMs, opts.logger);
  }

  /** External store observations do not hide a failed metadata refresh. */
  onStoreTime(serverTimeMs: number): void {
    if (this.closed || this.lastError !== null) return;
    this.publish(serverTimeMs);
  }

  private publish(serverTimeMs: number): void {
    const monotonicMs = this.monotonicNowMs();
    if (!isValidTimeMs(serverTimeMs) || !Number.isFinite(monotonicMs) || monotonicMs < 0) {
      this.sample = null;
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Invalid store time sample");
    }
    this.sample = {serverTimeMs, monotonicMs};
  }

  nowMs(): number {
    if (this.closed) throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store clock is closed");
    if (this.lastError !== null) throw this.lastError;
    const time = this.estimate(this.maxSampleAgeMs);
    if (time === null) throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store time is not fresh");
    return time;
  }

  nowIntervalMs(): TimeInterval {
    const nowMs = this.nowMs();
    return {earliestMs: nowMs, latestMs: nowMs};
  }

  /** Legacy fork/retention estimate, not a bounded safety input; never initiates a store read. */
  estimateNowMs(): number | null {
    return this.closed || this.lastError !== null ? null : this.estimate(Infinity);
  }

  start(): Promise<void> {
    if (this.closed)
      return Promise.reject(new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store clock is closed"));
    if (this.starting !== null) return this.starting;
    if (this.running) {
      try {
        this.nowMs();
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    }
    this.running = true;
    this.starting = Promise.resolve()
      .then(async () => {
        // A signer sharing the store may already have supplied a validated observation.
        if (this.lastError !== null || this.estimate(this.maxSampleAgeMs) === null) await this.refresh();
        this.nowMs();
        this.schedule();
      })
      .catch((error: unknown) => {
        this.running = false;
        this.clearTimer();
        throw error;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  /** Administrative/background I/O only. Never called by a signing-time read. */
  refresh(): Promise<void> {
    if (this.closed)
      return Promise.reject(new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store clock is closed"));
    this.refreshing ??= Promise.resolve()
      .then(async () => {
        if (this.closed) throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store clock is closed");
        const time = await verifyMeta(this.store, this.genesisValidatorsRoot);
        if (this.closed) throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Store clock is closed");
        this.publish(time);
        this.lastError = null;
      })
      .catch((error: unknown) => {
        this.sample = null;
        this.lastError =
          error instanceof SignerError && error.code === SignerErrorCode.INTERNAL
            ? new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, error.message)
            : error;
        throw this.lastError;
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.running = false;
    this.sample = null;
    this.clearTimer();
    // The store API has no cancellation; its wrapper bounds this wait and ignores late replies.
    await this.refreshing?.catch(() => {});
  }

  private schedule(): void {
    this.clearTimer();
    if (!this.running || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh()
        .catch(() => {})
        .finally(() => this.schedule());
    }, this.refreshIntervalMs);
    this.timer.unref();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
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
