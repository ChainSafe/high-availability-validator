import {ChainForkConfig} from "@lodestar/config";
import {Slot} from "@lodestar/types";
import {SlotTime} from "../clock.js";
import {FUTURE_TOLERANCE_MS} from "../constants.js";
import {SignerError, SignerErrorCode} from "../util/errors.js";

/** A slot guard (02 "Shared definitions"). Throws BAD_REQUEST. */
export type SlotGuard = (slot: Slot, nowMs: number, slotTime: SlotTime) => void;

/** Not-future guard: refuse if `startTimeMs(slot) > now + FUTURE_TOLERANCE_MS`. Throws BAD_REQUEST. */
export function assertNotFuture(slot: Slot, nowMs: number, slotTime: SlotTime): void {
  if (slotTime.slotStartTimeMs(slot) > nowMs + FUTURE_TOLERANCE_MS) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Slot is in the future");
  }
}

/** Future-only guard: refuse if `slot <= currentSlot`. No tolerance. Throws BAD_REQUEST. */
export function assertFutureOnly(slot: Slot, nowMs: number, slotTime: SlotTime): void {
  if (slot <= slotTime.slotAtTimeMs(nowMs)) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Slot is not in the future");
  }
}

/**
 * Fork range (02, D13): refuse a signing slot in a fork older than the previous fork.
 * "Current" = fork active at `currentSlot` per the configured schedule; "previous" = the one before it.
 * Later forks are not refused here. Throws BAD_REQUEST.
 */
export function assertForkInRange(config: ChainForkConfig, signingSlot: Slot, currentSlot: Slot): void {
  const current = config.getForkInfo(Math.max(currentSlot, 0));
  const previousSeq = config.forks[current.prevForkName].seq;
  if (config.getForkSeq(signingSlot) < previousSeq) {
    throw new SignerError(
      {code: SignerErrorCode.BAD_REQUEST},
      "Signing slot is in a fork older than the previous fork"
    );
  }
}
