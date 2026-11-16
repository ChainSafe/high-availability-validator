import {describe, expect, it} from "vitest";
import {createChainForkConfig} from "@lodestar/config";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {SlotTime} from "../../../src/clock.js";
import {FUTURE_TOLERANCE_MS} from "../../../src/constants.js";
import {assertForkInRange, assertFutureOnly, assertNotFuture} from "../../../src/signing/guards.js";
import {SignerErrorCode} from "../../../src/util/errors.js";

describe("signing / guards", () => {
  const slotTime = new SlotTime(0, {SLOT_DURATION_MS: 12_000});
  const slotMs = (slot: number): number => slot * 12_000;

  describe("not future", () => {
    it("allows a slot starting at exactly now + tolerance", () => {
      const now = slotMs(100) - FUTURE_TOLERANCE_MS;
      expect(() => assertNotFuture(100, now, slotTime)).not.toThrow();
    });

    it("refuses a slot starting 1 ms after now + tolerance", () => {
      const now = slotMs(100) - FUTURE_TOLERANCE_MS - 1;
      expect(() => assertNotFuture(100, now, slotTime)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });

    it("allows past and current slots", () => {
      expect(() => assertNotFuture(1, slotMs(100), slotTime)).not.toThrow();
      expect(() => assertNotFuture(100, slotMs(100) + 5, slotTime)).not.toThrow();
    });
  });

  describe("future only", () => {
    it("refuses the current slot, even at its last millisecond", () => {
      expect(() => assertFutureOnly(100, slotMs(100), slotTime)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
      expect(() => assertFutureOnly(100, slotMs(101) - 1, slotTime)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });

    it("refuses past slots", () => {
      expect(() => assertFutureOnly(99, slotMs(100), slotTime)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });

    it("allows the next slot, even 1 ms before it starts", () => {
      expect(() => assertFutureOnly(101, slotMs(101) - 1, slotTime)).not.toThrow();
    });

    it("has no tolerance: the next slot is refused once it starts", () => {
      expect(() => assertFutureOnly(101, slotMs(101), slotTime)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });
  });

  describe("fork range", () => {
    // altair@1, bellatrix@2, capella@3, deneb@4, electra@5
    const config = createChainForkConfig({
      ALTAIR_FORK_EPOCH: 1,
      BELLATRIX_FORK_EPOCH: 2,
      CAPELLA_FORK_EPOCH: 3,
      DENEB_FORK_EPOCH: 4,
      ELECTRA_FORK_EPOCH: 5,
      FULU_FORK_EPOCH: Infinity,
      GLOAS_FORK_EPOCH: Infinity,
      HEZE_FORK_EPOCH: Infinity,
    });
    const epochSlot = (epoch: number): number => epoch * SLOTS_PER_EPOCH;
    const currentSlot = epochSlot(5) + 3; // electra; previous = deneb

    it("allows the current fork", () => {
      expect(() => assertForkInRange(config, currentSlot, currentSlot)).not.toThrow();
    });

    it("allows the previous fork, down to its first slot", () => {
      expect(() => assertForkInRange(config, epochSlot(4), currentSlot)).not.toThrow();
    });

    it("refuses the last slot of the fork before the previous fork", () => {
      expect(() => assertForkInRange(config, epochSlot(4) - 1, currentSlot)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
      expect(() => assertForkInRange(config, 0, currentSlot)).toThrow(
        expect.objectContaining({code: SignerErrorCode.BAD_REQUEST})
      );
    });

    it("allows later forks", () => {
      const configWithFulu = createChainForkConfig({...config, FULU_FORK_EPOCH: 6});
      expect(() => assertForkInRange(configWithFulu, epochSlot(10), currentSlot)).not.toThrow();
    });

    it("phase0 as current fork refuses nothing", () => {
      expect(() => assertForkInRange(config, 0, 3)).not.toThrow();
      expect(() => assertForkInRange(config, 0, -10)).not.toThrow();
    });

    it("previous fork tracks the current fork at the boundary", () => {
      // current = deneb (first slot of epoch 4) → previous = capella
      expect(() => assertForkInRange(config, epochSlot(3), epochSlot(4))).not.toThrow();
      expect(() => assertForkInRange(config, epochSlot(3) - 1, epochSlot(4))).toThrow();
      // one slot earlier, current = capella → bellatrix allowed
      expect(() => assertForkInRange(config, epochSlot(3) - 1, epochSlot(4) - 1)).not.toThrow();
    });
  });
});
