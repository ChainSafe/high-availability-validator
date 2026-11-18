import {afterEach, describe, expect, it, vi} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {SlotTime, StoreClock, StoreClockOptions, SystemClock} from "../../src/clock.js";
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

describe("SystemClock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the system time, with no I/O", async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const clock = new SystemClock();
    expect(clock.estimateNowMs()).toBe(1_700_000_000_000);
    await expect(clock.nowMs()).resolves.toBe(1_700_000_000_000);
    vi.setSystemTime(1_700_000_005_000);
    await expect(clock.nowMs()).resolves.toBe(1_700_000_005_000);
  });
});

describe("StoreClock", () => {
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
    await expect(clock.nowMs()).resolves.toBe(5250);
    expect(get).not.toHaveBeenCalled();
  });

  it("uses the sample without refresh up to exactly the max age", async () => {
    const {clock, get, setMono} = setup();
    clock.onStoreTime(1000);
    setMono(TIME_SAMPLE_MAX_AGE_MS);
    await expect(clock.nowMs()).resolves.toBe(1000 + TIME_SAMPLE_MAX_AGE_MS);
    expect(get).not.toHaveBeenCalled();
  });

  it("refreshes a sample older than the max age by reading meta", async () => {
    const {clock, get, setMono, setServerTimeMs} = setup();
    clock.onStoreTime(1000);
    setMono(TIME_SAMPLE_MAX_AGE_MS + 1);
    setServerTimeMs(99_000);
    await expect(clock.nowMs()).resolves.toBe(99_000);
    expect(get.mock.calls).toEqual([[META_KEY]]);
  });

  it("refreshes when there is no sample", async () => {
    const {clock, setServerTimeMs} = setup();
    setServerTimeMs(7);
    await expect(clock.nowMs()).resolves.toBe(7);
  });

  it("store failure → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup();
    get.mockRejectedValue(Error("down"));
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("store timeout → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup({storeTimeoutMs: 10});
    get.mockReturnValue(new Promise(() => {}));
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("invalid server time → STORE_UNAVAILABLE", async () => {
    const {clock, get} = setup();
    get.mockResolvedValue({record: metaRecord(), serverTimeMs: Number.NaN});
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it("meta absent or for another network → STORE_UNAVAILABLE", async () => {
    for (const record of [null, metaRecord(root(2))]) {
      const {clock, get} = setup();
      get.mockResolvedValueOnce({record, serverTimeMs: 1});
      await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    }
  });

  it("unparseable meta → STORE_CORRUPTED", async () => {
    const {clock, get} = setup();
    get.mockResolvedValueOnce({record: {value: new Uint8Array([1]), version: "1"}, serverTimeMs: 1});
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_CORRUPTED});
  });

  it("never publishes a sample from a failed meta refresh", async () => {
    for (const record of [null, metaRecord(root(2)), {value: new Uint8Array([1]), version: "1"}]) {
      const {clock, get} = setup();
      get.mockResolvedValue({record, serverTimeMs: 999_000});
      await expect(clock.nowMs()).rejects.toBeDefined();
      expect(clock.estimateNowMs()).toBeNull();
      await expect(clock.nowMs()).rejects.toBeDefined();
      expect(get).toHaveBeenCalledTimes(2);
    }
  });

  it.each([Number.NaN, Infinity, -1])("invalid counter %s invalidates the cached sample", async (counter) => {
    const {clock, get, setMono} = setup();
    clock.onStoreTime(5000);
    setMono(counter);
    expect(clock.estimateNowMs()).toBeNull();
    get.mockRejectedValue(Error("down"));
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it.each([Number.NaN, Infinity, -1])("rejects an invalid sample age %s", (maxSampleAgeMs) => {
    expect(() => setup({maxSampleAgeMs})).toThrow("maxSampleAgeMs");
  });

  it("a failed refresh does not block the next one", async () => {
    const {clock, get, setServerTimeMs} = setup();
    get.mockRejectedValueOnce(Error("down"));
    await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    setServerTimeMs(42);
    await expect(clock.nowMs()).resolves.toBe(42);
  });

  it("concurrent callers share one refresh", async () => {
    const {clock, get} = setup();
    const gate = deferred<StoreRead>();
    get.mockReturnValue(gate.promise);
    const p1 = clock.nowMs();
    const p2 = clock.nowMs();
    gate.resolve({record: metaRecord(), serverTimeMs: 1});
    await expect(Promise.all([p1, p2])).resolves.toEqual([1, 1]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  describe("trustElapsed: false", () => {
    it("reads the store on every nowMs and adds no elapsed time", async () => {
      const {clock, get, setMono, setServerTimeMs} = setup({trustElapsed: false});
      setServerTimeMs(5000);
      await expect(clock.nowMs()).resolves.toBe(5000);
      setMono(30_000);
      setServerTimeMs(6000);
      await expect(clock.nowMs()).resolves.toBe(6000);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it("estimate is the raw latest sample", () => {
      const {clock, setMono} = setup({trustElapsed: false});
      expect(clock.estimateNowMs()).toBeNull();
      clock.onStoreTime(5000);
      setMono(30_000);
      expect(clock.estimateNowMs()).toBe(5000);
    });

    it("a sample from another read does not replace the refresh", async () => {
      const {clock, get} = setup({trustElapsed: false});
      clock.onStoreTime(5000);
      get.mockRejectedValue(Error("down"));
      await expect(clock.nowMs()).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    });
  });
});
