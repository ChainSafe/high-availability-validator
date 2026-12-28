import {isValidTimeMs} from "@lodestar/clock";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {Epoch, Root, Slot} from "@lodestar/types";
import {Logger} from "@lodestar/utils";
import {FUTURE_TOLERANCE_MS, MAX_CAS_ATTEMPTS} from "../constants.js";
import {LockQueueMetrics} from "../metrics.js";
import {SlashingStore} from "../slashingStore/slashingStore.js";
import {PubkeyHex} from "../types.js";
import {RecordDecodeError, SignerError, SignerErrorCode} from "../util/errors.js";
import {LockQueue} from "../util/lockQueue.js";
import {
  AttestationRecord,
  BlockRecord,
  XmssLeafRecord,
  attestationKey,
  attestationRecordHigh,
  blockKey,
  blockRecordHigh,
  decodeAttestationRecord,
  decodeBlockRecord,
  decodeXmssLeafRecord,
  encodeAttestationRecord,
  encodeBlockRecord,
  encodeXmssLeafRecord,
  updateAttestationRecord,
  updateBlockRecord,
  updateXmssLeafRecord,
  xmssLeafKey,
  xmssLeafRecordHigh,
} from "./records.js";
import {
  RuleDecision,
  RuleResult,
  attestedInEpoch,
  checkAttestationRules,
  checkBlockRules,
  checkXmssLeafRules,
} from "./rules.js";
import {AttestedStatus, CheckAndSetResult} from "./types.js";

export interface SlashingProtectionOptions {
  /** Store wrapper with timeouts and error mapping */
  store: SlashingStore;
  /** Start time of `slot` in unix ms, from the network config */
  slotStartTimeMs: (slot: Slot) => number;
  /** Earliest possible current time from the signer's clock. Evaluated inside the lock on every CAS attempt, before any write. */
  getTimeLowerBoundMs: () => number;
  /** Slot at boot's validated clock upper endpoint + tolerance. Negative only before genesis. */
  bootSlot: Slot;
  logger: Logger;
  metrics?: LockQueueMetrics;
}

interface RecordCodec<R> {
  decode(bytes: Uint8Array): R;
  encode(record: R): Uint8Array;
  /** Highest slot / target epoch, entries and lowerBound included */
  high(record: R | null): number | null;
}

const blockCodec: RecordCodec<BlockRecord> = {
  decode: decodeBlockRecord,
  encode: encodeBlockRecord,
  high: blockRecordHigh,
};

const attestationCodec: RecordCodec<AttestationRecord> = {
  decode: decodeAttestationRecord,
  encode: encodeAttestationRecord,
  high: attestationRecordHigh,
};

const xmssLeafCodec: RecordCodec<XmssLeafRecord> = {
  decode: decodeXmssLeafRecord,
  encode: encodeXmssLeafRecord,
  high: xmssLeafRecordHigh,
};

export interface XmssLeafCheckResult extends CheckAndSetResult {
  leaf: number;
}

/**
 * Per record key with one in-process lock, an in-memory floor for rollback detection,
 * and a compare-and-swap loop of at most `MAX_CAS_ATTEMPTS` attempts.
 */
export class SlashingProtection {
  private readonly store: SlashingStore;
  private readonly slotStartTimeMs: (slot: Slot) => number;
  private readonly getTimeLowerBoundMs: () => number;
  private readonly logger: Logger;
  private readonly lock: LockQueue;
  private readonly bootSlot: Slot;
  private readonly bootEpoch: Epoch;
  /** Highest slot / target epoch this signer has read or written, per record key */
  private readonly floors = new Map<string, number>();

  constructor(opts: SlashingProtectionOptions) {
    if (!Number.isSafeInteger(opts.bootSlot)) {
      throw new SignerError({code: SignerErrorCode.INTERNAL}, "Invalid boot slot");
    }
    this.store = opts.store;
    this.slotStartTimeMs = opts.slotStartTimeMs;
    this.getTimeLowerBoundMs = opts.getTimeLowerBoundMs;
    this.logger = opts.logger;
    this.lock = new LockQueue(opts.metrics);
    this.bootSlot = opts.bootSlot;
    this.bootEpoch = Math.floor(opts.bootSlot / SLOTS_PER_EPOCH);
    this.logger.info("Slashing protection boot floor", {bootSlot: this.bootSlot, bootEpoch: this.bootEpoch});
  }

  checkAndSetBlock(pubkey: PubkeyHex, slot: Slot, signingRoot: Root): Promise<CheckAndSetResult> {
    return this.checkAndSet(
      blockKey(pubkey),
      blockCodec,
      slot,
      (record) => {
        this.assertBootFloor(slot > this.bootSlot);
        return checkBlockRules(record, slot, signingRoot);
      },
      (record) => updateBlockRecord(record, {slot, signingRoot})
    );
  }

  checkAndSetAttestation(
    pubkey: PubkeyHex,
    source: Epoch,
    target: Epoch,
    signingRoot: Root
  ): Promise<CheckAndSetResult> {
    return this.checkAndSet(
      attestationKey(pubkey),
      attestationCodec,
      target * SLOTS_PER_EPOCH,
      (record) => {
        this.assertBootFloor(target > this.bootEpoch && source >= this.bootEpoch);
        return checkAttestationRules(record, source, target, signingRoot);
      },
      (record) => updateAttestationRecord(record, {sourceEpoch: source, targetEpoch: target, signingRoot})
    );
  }

  async hasAttestedInEpoch(pubkey: PubkeyHex, epoch: Epoch): Promise<AttestedStatus> {
    const {record} = await this.store.get(attestationKey(pubkey));
    const decoded = record === null ? null : decodeOrThrow(attestationCodec, record.value);
    return attestedInEpoch(decoded, epoch);
  }

  async hasXmssLeafRecord(pubkey: PubkeyHex): Promise<boolean> {
    const {record} = await this.store.get(xmssLeafKey(pubkey));
    if (record === null) return false;
    const decoded = decodeOrThrow(xmssLeafCodec, record.value);
    const prevFloor = this.floors.get(xmssLeafKey(pubkey));
    if (prevFloor === undefined || decoded.lastUsedLeaf > prevFloor) {
      this.floors.set(xmssLeafKey(pubkey), decoded.lastUsedLeaf);
    }
    return true;
  }

  /**
   * Atomically initialize an XMSS leaf record at `lastUsedLeaf = 0` (leaf 0 reserved for PoP)
   * if and only if no record exists yet in the store. Returns `true` if created, `false` if one
   * already existed (never overwrites or resets an existing counter).
   */
  async initializeXmssLeafRecord(pubkey: PubkeyHex, firstLeaf: number, lastLeaf: number): Promise<boolean> {
    const key = xmssLeafKey(pubkey);
    return this.lock.run(key, async () => {
      const {record} = await this.store.get(key);
      if (record !== null) {
        const decoded = decodeOrThrow(xmssLeafCodec, record.value);
        this.floors.set(key, Math.max(decoded.lastUsedLeaf, this.floors.get(key) ?? decoded.lastUsedLeaf));
        return false;
      }
      const initial: XmssLeafRecord = {lastUsedLeaf: 0, firstLeaf, lastLeaf, entries: []};
      const version = await this.store.put(key, xmssLeafCodec.encode(initial), null);
      if (version !== null) {
        this.floors.set(key, Math.max(0, this.floors.get(key) ?? 0));
        return true;
      }
      // Another replica created it concurrently; validate it decodes cleanly.
      const reread = await this.store.get(key);
      if (reread.record === null) {
        throw new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "XMSS leaf record initialization race failed");
      }
      const decoded = decodeOrThrow(xmssLeafCodec, reread.record.value);
      this.floors.set(key, Math.max(decoded.lastUsedLeaf, this.floors.get(key) ?? decoded.lastUsedLeaf));
      return false;
    });
  }

  /**
   * Commit-before-sign OTS leaf allocation using linearizable CAS on `xmss/<pubkey>`.
   * Guarantees across all active replicas that:
   * - No two distinct duties ever receive the same OTS leaf index.
   * - Divergent signing roots for the same `(domainType, signingSlot)` duty are refused without wasting a leaf.
   * - Identical-root retries reuse the same leaf record without consuming a second leaf.
   * - Store rollback of `lastUsedLeaf` is detected via `this.floors` and rejected with `STORE_CORRUPTED`.
   */
  checkAndSetXmssLeaf(
    pubkey: PubkeyHex,
    duty: string,
    slot: Slot,
    signingRoot: Root,
    firstLeaf: number,
    lastLeaf: number,
    opts?: {enforceNotFuture?: boolean}
  ): Promise<XmssLeafCheckResult> {
    const key = xmssLeafKey(pubkey);
    const enforceNotFuture = opts?.enforceNotFuture ?? true;
    return this.lock.run(key, async () => {
      for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt++) {
        const {record} = await this.store.get(key);
        const decoded = record === null ? null : decodeOrThrow(xmssLeafCodec, record.value);

        // Rollback detection: lastUsedLeaf must never decrease
        const high = xmssLeafCodec.high(decoded);
        const floor = this.floors.get(key);
        if (floor !== undefined && (high === null || high < floor)) {
          this.logger.error("Slashing store rollback detected on XMSS leaf record", {key, floor, high});
          throw new SignerError({code: SignerErrorCode.STORE_CORRUPTED}, "Slashing store rollback detected");
        }
        if (high !== null) {
          this.floors.set(key, high);
        }

        const nowMs = this.getTimeLowerBoundMs();
        if (!isValidTimeMs(nowMs)) {
          throw new SignerError({code: SignerErrorCode.TIME_UNAVAILABLE}, "Invalid time lower bound");
        }
        if (enforceNotFuture && this.slotStartTimeMs(slot) > nowMs + FUTURE_TOLERANCE_MS) {
          throw new SignerError(
            {code: SignerErrorCode.EARLY_SIGNING_ATTEMPT},
            "Refused: message cannot be signed early"
          );
        }

        const decision = checkXmssLeafRules(decoded, duty, signingRoot, firstLeaf, lastLeaf);
        if (decision.result === RuleResult.refuse) {
          throw new SignerError({code: SignerErrorCode.SIGNING_REFUSED}, `Refused: ${decision.reason}`);
        }
        if (decision.result === RuleResult.allowNoWrite) {
          return {wrote: false, leaf: decision.leaf};
        }

        const next = updateXmssLeafRecord(decoded as XmssLeafRecord, {
          duty,
          slot,
          leaf: decision.leaf,
          signingRoot,
        });
        const version = await this.store.put(key, xmssLeafCodec.encode(next), record?.version ?? null);
        if (version !== null) {
          this.floors.set(key, Math.max(next.lastUsedLeaf, this.floors.get(key) ?? next.lastUsedLeaf));
          return {wrote: true, leaf: decision.leaf};
        }
        this.logger.debug("XMSS leaf compare-and-swap conflict", {key, attempt});
      }
      throw new SignerError(
        {code: SignerErrorCode.STORE_UNAVAILABLE},
        `XMSS leaf compare-and-swap failed ${MAX_CAS_ATTEMPTS} times`
      );
    });
  }

  /** Applies even to identical re-signs; store contents cannot weaken the boot fence. */
  private assertBootFloor(valid: boolean): void {
    if (!valid) {
      throw new SignerError(
        {code: SignerErrorCode.BOOT_FLOOR_REFUSED, bootSlot: this.bootSlot, bootEpoch: this.bootEpoch},
        "Refused: duty below boot floor"
      );
    }
  }

  private checkAndSet<R>(
    key: string,
    codec: RecordCodec<R>,
    /** Cannot be signed before this slot starts: the block slot, or the first slot of the attestation target epoch */
    notBeforeSlot: Slot,
    decide: (record: R | null) => RuleDecision,
    insert: (record: R | null) => R
  ): Promise<CheckAndSetResult> {
    return this.lock.run(key, async () => {
      for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt++) {
        const {record} = await this.store.get(key);
        const decoded = record === null ? null : decodeOrThrow(codec, record.value);

        // Rollback detection
        const high = codec.high(decoded);
        const floor = this.floors.get(key);
        if (floor !== undefined && (high === null || high < floor)) {
          this.logger.error("Slashing store rollback detected", {floor, high});
          throw new SignerError({code: SignerErrorCode.STORE_CORRUPTED}, "Slashing store rollback detected");
        }
        if (high !== null) {
          this.floors.set(key, high);
        }

        // The injected clock is the only time authority; store time reaches signing only through a StoreClock.
        const nowMs = this.getTimeLowerBoundMs();
        if (!isValidTimeMs(nowMs)) {
          throw new SignerError({code: SignerErrorCode.TIME_UNAVAILABLE}, "Invalid time lower bound");
        }
        if (this.slotStartTimeMs(notBeforeSlot) > nowMs + FUTURE_TOLERANCE_MS) {
          throw new SignerError(
            {code: SignerErrorCode.EARLY_SIGNING_ATTEMPT},
            "Refused: message cannot be signed early"
          );
        }

        const decision = decide(decoded);
        if (decision.result === RuleResult.refuse) {
          throw new SignerError({code: SignerErrorCode.SIGNING_REFUSED}, `Refused: ${decision.reason}`);
        }
        if (decision.result === RuleResult.allowNoWrite) {
          return {wrote: false};
        }

        const next = insert(decoded);
        const version = await this.store.put(key, codec.encode(next), record?.version ?? null);
        if (version !== null) {
          // just check that the put succeeded
          const nextHigh = codec.high(next);
          if (nextHigh !== null) {
            this.floors.set(key, Math.max(nextHigh, this.floors.get(key) ?? nextHigh));
          }
          return {wrote: true};
        }
        // Lost the compare-and-swap race: re-read and re-evaluate
        this.logger.debug("Slashing store compare-and-swap conflict", {key, attempt});
      }
      throw new SignerError(
        {code: SignerErrorCode.STORE_UNAVAILABLE},
        `Slashing store compare-and-swap failed ${MAX_CAS_ATTEMPTS} times`
      );
    });
  }
}

function decodeOrThrow<R>(codec: RecordCodec<R>, bytes: Uint8Array): R {
  try {
    return codec.decode(bytes);
  } catch (e) {
    if (e instanceof RecordDecodeError) {
      throw new SignerError({code: SignerErrorCode.STORE_CORRUPTED}, `Slashing record invalid: ${e.message}`);
    }
    throw e;
  }
}
