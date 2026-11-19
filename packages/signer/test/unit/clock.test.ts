import {afterEach, describe, expect, it, vi} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {SlotTime, StoreClock, StoreClockOptions} from "../../src/clock.js";
import {META_KEY, TIME_SAMPLE_MAX_AGE_MS} from "../../src/constants.js";
import {encodeMetaRecord} from "../../src/slashingProtection/records.js";
import {ISlashingStore, StoreRead} from "../../src/slashingStore/interface.js";
import {SignerErrorCode} from "../../src/util/errors.js";
import {deferred} from "../utils/defer.js";
import {getMockLogger} from "../utils/logger.js";
import {root} from "../utils/roots.js";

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
  const clocks: StoreClock[] = [];
  afterEach(async () => {
    await Promise.all(clocks.splice(0).map((clock) => clock.close()));
    vi.useRealTimers();
  });
  const GVR = root(1);
  const metaRecord = (gvr = GVR): StoreRead["record"] => ({
    value: encodeMetaRecord({version: 1, genesisValidatorsRoot: gvr}),
    version: "1",
  });

  function setup(opts: Partial<StoreClockOptions> = {}) {
    let mono = 0;
    let serverTimeMs = 0;
    const get = vi.fn(async (_key: string): Promise<StoreRead> => ({record: metaRecord(), serverTimeMs}));
    const store: ISlashingStore = {get, put: async () => null};
    const clock = new StoreClock({
      store,
      genesisValidatorsRoot: GVR,
      logger: getMockLogger(),
      monotonicNowMs: () => mono,
      ...opts,
    });
    clocks.push(clock);
    return {
      clock,
      get,
      setMono: (ms: number) => {
        mono = ms;
      },
      setServerTimeMs: (ms: number) => {
        serverTimeMs = ms;
      },
    };
  }

  it("estimates now as sample + monotonic elapsed", async () => {
    const {clock, get, setMono} = setup();
    expect(clock.estimateNowMs()).toBeNull();
    clock.onStoreTime(5000);
    setMono(250);
    expect(clock.estimateNowMs()).toBe(5250);
    expect(clock.nowMs()).toBe(5250);
    expect(get).not.toHaveBeenCalled();
  });

  it("uses the sample without refresh up to exactly the max age", async () => {
    const {clock, get, setMono} = setup();
    clock.onStoreTime(1000);
    setMono(TIME_SAMPLE_MAX_AGE_MS);
    expect(clock.nowMs()).toBe(1000 + TIME_SAMPLE_MAX_AGE_MS);
    expect(get).not.toHaveBeenCalled();
  });

  it("refuses an expired read synchronously until explicitly refreshed outside signing", async () => {
    const {clock, get, setMono, setServerTimeMs} = setup();
    clock.onStoreTime(1000);
    setMono(TIME_SAMPLE_MAX_AGE_MS + 1);
    setServerTimeMs(99_000);
    expect(() => clock.nowMs()).toThrow("not fresh");
    expect(get).not.toHaveBeenCalled();
    await clock.refresh();
    expect(clock.nowMs()).toBe(99_000);
    expect(get.mock.calls).toEqual([[META_KEY]]);
  });

  it("startup establishes time when there is no sample", async () => {
    const {clock, setServerTimeMs} = setup();
    setServerTimeMs(7);
    await clock.start();
    expect(clock.nowMs()).toBe(7);
  });

  it("store failure → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup();
    get.mockRejectedValue(Error("down"));
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("store timeout → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup({storeTimeoutMs: 10});
    get.mockReturnValue(new Promise(() => {}));
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("invalid server time → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup();
    get.mockResolvedValue({record: metaRecord(), serverTimeMs: Number.NaN});
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("meta absent or for another network → STORE_UNAVAILABLE", async () => {
    for (const record of [null, metaRecord(root(2))]) {
      const {clock, get} = setup();
      get.mockResolvedValueOnce({record, serverTimeMs: 1});
      await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    }
  });

  it("unparseable meta → STORE_CORRUPTED", async () => {
    const {clock, get} = setup();
    get.mockResolvedValueOnce({record: {value: new Uint8Array([1]), version: "1"}, serverTimeMs: 1});
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_CORRUPTED});
  });

  it("never publishes a sample from a failed meta refresh", async () => {
    for (const record of [null, metaRecord(root(2)), {value: new Uint8Array([1]), version: "1"}]) {
      const {clock, get} = setup();
      get.mockResolvedValue({record, serverTimeMs: 999_000});
      await expect(clock.refresh()).rejects.toBeDefined();
      expect(clock.estimateNowMs()).toBeNull();
      await expect(clock.refresh()).rejects.toBeDefined();
      expect(get).toHaveBeenCalledTimes(2);
    }
  });

  it.each([Number.NaN, Infinity, -1])("invalid counter %s invalidates the cached sample", async (counter) => {
    const {clock, get, setMono} = setup();
    clock.onStoreTime(5000);
    setMono(counter);
    expect(clock.estimateNowMs()).toBeNull();
    get.mockRejectedValue(Error("down"));
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it.each([Number.NaN, Infinity, -1])("rejects an invalid sample age %s", (maxSampleAgeMs) => {
    expect(() => setup({maxSampleAgeMs})).toThrow("maxSampleAgeMs");
  });

  it("a failed refresh does not block the next one", async () => {
    const {clock, get, setServerTimeMs} = setup();
    get.mockRejectedValueOnce(Error("down"));
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    setServerTimeMs(42);
    await clock.refresh();
    expect(clock.nowMs()).toBe(42);
  });

  it("concurrent callers share one refresh", async () => {
    const {clock, get} = setup();
    const gate = deferred<StoreRead>();
    get.mockReturnValue(gate.promise);
    const p1 = clock.refresh();
    const p2 = clock.refresh();
    gate.resolve({record: metaRecord(), serverTimeMs: 1});
    await Promise.all([p1, p2]);
    expect(clock.nowMs()).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("rejects synchronous mode without a trusted elapsed counter", () => {
    expect(() => setup({trustElapsed: false})).toThrow("trusted elapsed counter");
  });

  it("polls in the background, fails closed on failed refresh and recovers without a signing read", async () => {
    vi.useFakeTimers();
    const {clock, get, setServerTimeMs, setMono} = setup({refreshIntervalMs: 1000});
    await clock.start();
    setServerTimeMs(10_000);
    setMono(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clock.nowMs()).toBe(10_000);
    get.mockRejectedValueOnce(Error("offline"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(() => clock.nowMs()).toThrow();
    clock.onStoreTime(99_000); // Another store read cannot conceal failed metadata validation.
    expect(() => clock.nowMs()).toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(clock.nowMs()).toBe(10_000);
    await clock.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(() => clock.nowMs()).toThrow("closed");
    await expect(clock.start()).rejects.toThrow("closed");
  });

  it("does not overlap an underlying store operation after its wrapper times out", async () => {
    vi.useFakeTimers();
    const {clock, get} = setup({storeTimeoutMs: 10});
    const gate = deferred<StoreRead>();
    get.mockReturnValue(gate.promise);
    const first = expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    await vi.advanceTimersByTimeAsync(10);
    await first;
    await expect(clock.refresh()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    expect(get).toHaveBeenCalledTimes(1);
    gate.resolve({record: metaRecord(), serverTimeMs: 99_000});
    await vi.advanceTimersByTimeAsync(0);
    expect(clock.estimateNowMs()).toBeNull();
  });

  it("shutdown ignores an outstanding store reply and clears background polling", async () => {
    vi.useFakeTimers();
    const {clock, get} = setup({storeTimeoutMs: 10});
    const gate = deferred<StoreRead>();
    get.mockReturnValue(gate.promise);
    const start = expect(clock.start()).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(0);
    const closing = clock.close();
    gate.resolve({record: metaRecord(), serverTimeMs: 99_000});
    await closing;
    await start;
    expect(clock.estimateNowMs()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
