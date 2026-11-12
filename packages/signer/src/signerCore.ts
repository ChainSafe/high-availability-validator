import {SecretKey} from "@chainsafe/blst";
import {BeaconConfig, ChainConfig, createBeaconConfig} from "@lodestar/config";
import {Epoch, Root} from "@lodestar/types";
import {Logger, byteArrayEquals, toPubkeyHex} from "@lodestar/utils";
import {MonotonicNowMs, SlotTime, StoreClock} from "./clock.js";
import {DEFAULT_STORE_TIMEOUT_MS} from "./constants.js";
import {SignerError, SignerErrorCode} from "./errors.js";
import {HistoryLog} from "./history/historyLog.js";
import {SignerMetrics} from "./metrics.js";
import {StoreSlashingProtection} from "./slashing/protection.js";
import {META_KEY, RecordDecodeError, decodeMetaRecord} from "./slashing/records.js";
import {AttestedStatus, SlashingProtection} from "./slashing/types.js";
import {HistoryStore, SlashingStore} from "./stores/interface.js";
import {TimedSlashingStore} from "./stores/timedStore.js";
import {KeyMaterial, KeyScheme, PubkeyHex, PublicKeyInfo, SignerStatus} from "./types.js";

export interface SignerCoreOptions {
  network: {genesisValidatorsRoot: Root; genesisTime: number; chainConfig: ChainConfig};
  /** Connected and ready (03). Owned by the application. */
  store: SlashingStore;
  /** Optional (03c). Connected and ready. Owned by the application. */
  history?: {store: HistoryStore; retentionDays: number};
  /** Per store call. Default 2000. */
  storeTimeoutMs?: number;
  logger: Logger;
  metrics?: SignerMetrics;
}

/**
 * Optional, internal. Not part of the spec'd options; a test seam only.
 */
export interface SignerCoreInternalOptions {
  /** Monotonic clock for the slot-guard time estimate. Default `performance.now`. Never wall-clock. */
  monotonicNowMs?: MonotonicNowMs;
}

interface SignerCoreModules {
  config: BeaconConfig;
  slotTime: SlotTime;
  clock: StoreClock;
  slashing: SlashingProtection;
  history: HistoryLog | null;
  logger: Logger;
}

/**
 * Signs, and enforces slashing protection against the store it is given (02).
 * No I/O except through the stores passed in.
 */
export class SignerCore {
  protected readonly config: BeaconConfig;
  protected readonly slotTime: SlotTime;
  protected readonly clock: StoreClock;
  protected readonly slashing: SlashingProtection;
  protected readonly history: HistoryLog | null;
  protected readonly logger: Logger;

  /** Held only here. Never logged, never serialized, never in errors. */
  private readonly secretKeys = new Map<PubkeyHex, SecretKey>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private closed = false;
  private closing: Promise<void> | null = null;

  private constructor(modules: SignerCoreModules) {
    this.config = modules.config;
    this.slotTime = modules.slotTime;
    this.clock = modules.clock;
    this.slashing = modules.slashing;
    this.history = modules.history;
    this.logger = modules.logger;
  }

  /** Verifies the store (03 `meta`) before returning an instance. Rejects on any failure. */
  static async init(opts: SignerCoreOptions, internal: SignerCoreInternalOptions = {}): Promise<SignerCore> {
    const {network, logger} = opts;
    const storeTimeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    if (!Number.isFinite(storeTimeoutMs) || storeTimeoutMs <= 0) {
      throw new SignerError(SignerErrorCode.INTERNAL, "storeTimeoutMs must be a positive number");
    }
    if (network.genesisValidatorsRoot.length !== 32) {
      throw new SignerError(SignerErrorCode.INTERNAL, "genesisValidatorsRoot must be 32 bytes");
    }

    const config = createBeaconConfig(network.chainConfig, network.genesisValidatorsRoot);
    const slotTime = new SlotTime(network.genesisTime, config);

    // The clock refreshes by reading `meta`; the store reports every read as a time sample.
    let timedStore: TimedSlashingStore | null = null;
    const clock = new StoreClock({
      monotonicNowMs: internal.monotonicNowMs,
      refresh: async () => {
        if (timedStore === null) throw Error("Store not ready");
        try {
          await verifyMeta(timedStore, network.genesisValidatorsRoot);
        } catch (e) {
          if (e instanceof SignerError && e.code !== SignerErrorCode.STORE_UNAVAILABLE) {
            throw new SignerError(SignerErrorCode.STORE_UNAVAILABLE, e.message);
          }
          throw e;
        }
      },
    });
    timedStore = new TimedSlashingStore(opts.store, storeTimeoutMs, (t) => clock.recordSample(t));

    // First time sample
    await verifyMeta(timedStore, network.genesisValidatorsRoot);

    const slashing = new StoreSlashingProtection({
      store: timedStore,
      slotStartTimeMs: (slot) => slotTime.slotStartTimeMs(slot),
      logger,
    });

    let history: HistoryLog | null = null;
    if (opts.history !== undefined) {
      history = new HistoryLog({
        store: opts.history.store,
        retentionDays: opts.history.retentionDays,
        genesisValidatorsRoot: network.genesisValidatorsRoot,
        currentEpoch: () => {
          const nowMs = clock.estimateNowMs();
          return nowMs === null ? null : slotTime.epochAtTimeMs(nowMs);
        },
        epochDurationMs: slotTime.epochDurationMs,
        storeTimeoutMs,
        logger,
        metrics: opts.metrics,
      });
      history.start();
    }

    logger.info("Signer initialized", {history: history !== null});
    return new SignerCore({config, slotTime, clock, slashing, history, logger});
  }

  /** Reject new calls, wait for in-flight calls, final history flush, stop timers. Does not close the stores. */
  close(): Promise<void> {
    this.closing ??= this.doClose();
    return this.closing;
  }

  status(): SignerStatus {
    return {ready: !this.closed, keyCount: this.secretKeys.size};
  }

  addKey(key: KeyMaterial): PublicKeyInfo {
    this.assertOpen();
    if (key.scheme !== KeyScheme.bls12381) {
      throw new SignerError(SignerErrorCode.BAD_REQUEST, "Unsupported key scheme");
    }
    let secretKey: SecretKey;
    try {
      // Copies the bytes into native memory; the caller zeroes its buffer
      secretKey = SecretKey.fromBytes(key.secretKey);
    } catch {
      // Never include key material
      throw new SignerError(SignerErrorCode.BAD_REQUEST, "Invalid secret key");
    }
    // Always derived, never taken from the caller (02 Keys)
    const pubkey = toPubkeyHex(secretKey.toPublicKey().toBytes(true));
    if (!this.secretKeys.has(pubkey)) {
      this.secretKeys.set(pubkey, secretKey);
      this.logger.debug("Key added", {pubkey});
    }
    return {pubkey, scheme: KeyScheme.bls12381};
  }

  removeKey(pubkey: PubkeyHex): boolean {
    this.assertOpen();
    const removed = this.secretKeys.delete(pubkey);
    if (removed) this.logger.debug("Key removed", {pubkey});
    return removed;
  }

  publicKeys(): PublicKeyInfo[] {
    return Array.from(this.secretKeys.keys(), (pubkey) => ({pubkey, scheme: KeyScheme.bls12381}));
  }

  attested(epoch: Epoch, pubkeys: PubkeyHex[]): Promise<AttestedStatus[]> {
    return this.track(async () => {
      assertUint(epoch, "epoch");
      for (const pubkey of pubkeys) this.getSecretKey(pubkey);
      return Promise.all(pubkeys.map((pubkey) => this.slashing.hasAttestedInEpoch(pubkey, epoch)));
    });
  }

  // ---- internals ----

  /** Look up the key. Missing → KEY_NOT_FOUND. */
  protected getSecretKey(pubkey: PubkeyHex): SecretKey {
    const secretKey = this.secretKeys.get(pubkey);
    if (secretKey === undefined) {
      throw new SignerError(SignerErrorCode.KEY_NOT_FOUND, "Key not found");
    }
    return secretKey;
  }

  /** Run a request: reject when closed, track until settled, map unknown errors to INTERNAL */
  protected track<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed) {
      return Promise.reject(new SignerError(SignerErrorCode.INTERNAL, "Signer is closed"));
    }
    const request = (async () => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof SignerError) throw e;
        this.logger.error("Unexpected signer error", {}, e instanceof Error ? e : undefined);
        throw new SignerError(SignerErrorCode.INTERNAL, "Internal error", {cause: e});
      }
    })();
    this.inFlight.add(request);
    const remove = (): void => {
      this.inFlight.delete(request);
    };
    request.then(remove, remove);
    return request;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new SignerError(SignerErrorCode.INTERNAL, "Signer is closed");
    }
  }

  private async doClose(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(Array.from(this.inFlight));
    await this.history?.close();
    this.logger.info("Signer closed");
  }
}

/** Read `meta` and check it binds the store to `genesisValidatorsRoot` */
async function verifyMeta(store: TimedSlashingStore, genesisValidatorsRoot: Root): Promise<void> {
  const {record} = await store.get(META_KEY);
  if (record === null) {
    throw new SignerError(SignerErrorCode.INTERNAL, "Store meta is absent; initialize the store first");
  }
  let meta: ReturnType<typeof decodeMetaRecord>;
  try {
    meta = decodeMetaRecord(record.value);
  } catch (e) {
    if (e instanceof RecordDecodeError) {
      throw new SignerError(SignerErrorCode.STORE_UNAVAILABLE, `Store meta invalid: ${e.message}`);
    }
    throw e;
  }
  if (!byteArrayEquals(meta.genesisValidatorsRoot, genesisValidatorsRoot)) {
    throw new SignerError(SignerErrorCode.INTERNAL, "Store meta is bound to a different genesisValidatorsRoot");
  }
}

/** Non-negative safe integer, else BAD_REQUEST */
export function assertUint(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SignerError(SignerErrorCode.BAD_REQUEST, `Invalid ${what}`);
  }
}
