import {ChainForkConfig} from "@lodestar/config";
import {Slot} from "@lodestar/types";
import {SlotTime} from "../clock.js";
import {FUTURE_TOLERANCE_MS} from "../constants.js";
import {SignerError, SignerErrorCode} from "../util/errors.js";

export type SlotGuard = (slot: Slot, nowMs: number, slotTime: SlotTime) => void;

export function assertNotFuture(slot: Slot, nowMs: number, slotTime: SlotTime): void {
  if (slotTime.slotStartTimeMs(slot) > nowMs + FUTURE_TOLERANCE_MS) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Slot is in the future");
  }
}

export function assertFutureOnly(slot: Slot, nowMs: number, slotTime: SlotTime): void {
  if (slot <= slotTime.slotAtTimeMs(nowMs)) {
    throw new SignerError({code: SignerErrorCode.BAD_REQUEST}, "Slot is not in the future");
  }
}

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
