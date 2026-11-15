import {describe, expect, it, vi} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {SlotTime, StoreClock} from "../../src/clock.js";
import {TIME_SAMPLE_MAX_AGE_MS} from "../../src/constants.js";
import {SignerError, SignerErrorCode} from "../../src/util/errors.js";
import {deferred} from "../utils/defer.js";
import {getMockLogger} from "../utils/logger.js";

describe("SlotTime", () => {
  const st = new SlotTime(1000, {SLOT_DURATION_MS: 12_000});

  it("slot start times from genesis and SLOT_DURATION_MS", () => {
    expect(st.slotStartTimeMs(0)).toBe(1_000_000);
    expect(st.slotStartTimeMs(5)).toBe(1_000_000 + 5 * 12_000);
  });

  it("slot at time: start inclusive, end exclusive", () => {
    expect(st.slotAtTimeMs(1_000_000)).toBe(0);
    expect(st.slotAtTimeMs(1_000_000 + 11_999)).toBe(0);
    expect(st.slotAtTimeMs(1_000_000 + 12_000)).toBe(1);
    expect(st.slotAtTimeMs(999_999)).toBe(-1);
  });

  it("epoch at time and epoch duration", () => {
    expect(st.epochAtTimeMs(1_000_000 + SLOTS_PER_EPOCH * 12_000)).toBe(1);
    expect(st.epochAtTimeMs(1_000_000 + SLOTS_PER_EPOCH * 12_000 - 1)).toBe(0);
    expect(st.epochDurationMs).toBe(SLOTS_PER_EPOCH * 12_000);
  });
});

describe("StoreClock", () => {
  function setup(refresh: () => Promise<void> = async () => {}) {
    let mono = 0;
    const clock = new StoreClock({logger: getMockLogger(), refresh: vi.fn(refresh), monotonicNowMs: () => mono});
    return {
      clock,
      advance: (ms: number) => {
        mono += ms;
      },
    };
  }

  it("estimates now as sample + monotonic elapsed", async () => {
    const {clock, advance} = setup();
    expect(clock.estimateNowMs()).toBeNull();
    clock.recordSample(5000);
    advance(250);
    expect(clock.estimateNowMs()).toBe(5250);
    await expect(clock.nowMs()).resolves.toBe(5250);
  });

  it("uses the sample without refresh up to exactly the max age", async () => {
    const refresh = vi.fn(async () => {});
    let mono = 0;
    const clock = new StoreClock({logger: getMockLogger(), refresh, monotonicNowMs: () => mono});
    clock.recordSample(1000);
    mono = TIME_SAMPLE_MAX_AGE_MS;
    await expect(clock.nowMs()).resolves.toBe(1000 + TIME_SAMPLE_MAX_AGE_MS);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes a sample older than the max age", async () => {
    let mono = 0;
    let clock: StoreClock | null = null;
    const refresh = vi.fn(async () => {
      clock?.recordSample(99_000);
    });
    clock = new StoreClock({logger: getMockLogger(), refresh, monotonicNowMs: () => mono});
    clock.recordSample(1000);
    mono = TIME_SAMPLE_MAX_AGE_MS + 1;
    await expect(clock.nowMs()).resolves.toBe(99_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes when there is no sample", async () => {
    let clock: StoreClock | null = null;
    const refresh = vi.fn(async () => {
      clock?.recordSample(7);
    });
    clock = new StoreClock({logger: getMockLogger(), refresh, monotonicNowMs: () => 0});
    await expect(clock.nowMs()).resolves.toBe(7);
  });

  it("refresh failure → STORE_UNAVAILABLE", async () => {
    const clock = new StoreClock({
      logger: getMockLogger(),
      refresh: async () => {
        throw Error("down");
      },
      monotonicNowMs: () => 0,
    });
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("refresh failure keeps a SignerError STORE_UNAVAILABLE as is", async () => {
    const err = new SignerError({code: SignerErrorCode.STORE_UNAVAILABLE}, "meta mismatch");
    const clock = new StoreClock({
      logger: getMockLogger(),
      refresh: async () => {
        throw err;
      },
      monotonicNowMs: () => 0,
    });
    await expect(clock.nowMs()).rejects.toBe(err);
  });

  it("refresh that records no sample → STORE_UNAVAILABLE", async () => {
    const clock = new StoreClock({logger: getMockLogger(), refresh: async () => {}, monotonicNowMs: () => 0});
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("concurrent callers share one refresh", async () => {
    const gate = deferred<void>();
    let clock: StoreClock | null = null;
    const refresh = vi.fn(async () => {
      await gate.promise;
      clock?.recordSample(1);
    });
    clock = new StoreClock({logger: getMockLogger(), refresh, monotonicNowMs: () => 0});
    const p1 = clock.nowMs();
    const p2 = clock.nowMs();
    gate.resolve();
    await expect(Promise.all([p1, p2])).resolves.toEqual([1, 1]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
