import {Logger} from "@lodestar/utils";
import {SignerError, SignerErrorCode} from "../util/errors.js";
import {raceTimeout} from "../util/timers.js";
import {SlashingStore, StoreRead, Version} from "./interface.js";

export type TimeSampleListener = (serverTimeMs: number) => void;

/**
 * Wraps a `SlashingStore` for use by the signer:
 * - every call is raced against `timeoutMs` (the call itself is not aborted; a late result is ignored)
 * - every error or timeout becomes `STORE_UNAVAILABLE` (03: never sign on uncertainty)
 * - every successful `get` reports its `serverTimeMs` as a time sample (02)
 */
export class TimedSlashingStore {
  constructor(
    private readonly store: SlashingStore,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
    private readonly onTimeSample?: TimeSampleListener
  ) {}

  async get(key: string): Promise<StoreRead> {
    let read: StoreRead;
    try {
      read = await raceTimeout(this.store.get(key), this.timeoutMs);
    } catch (e) {
      this.logger.warn("Slashing store get failed", {key}, e instanceof Error ? e : undefined);
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Slashing store get failed", {cause: e});
    }
    if (typeof read?.serverTimeMs !== "number" || !Number.isFinite(read.serverTimeMs)) {
      throw new SignerError(
        {code: SignerErrorCode.STORE_UNAVAILABLE},
        "Slashing store returned an invalid server time"
      );
    }
    this.onTimeSample?.(read.serverTimeMs);
    return read;
  }

  async put(key: string, value: Uint8Array, expected: Version | null): Promise<Version | null> {
    try {
      return await raceTimeout(this.store.put(key, value, expected), this.timeoutMs);
    } catch (e) {
      this.logger.warn("Slashing store put failed", {key}, e instanceof Error ? e : undefined);
      throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "Slashing store put failed", {cause: e});
    }
  }
}
