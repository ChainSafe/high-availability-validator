import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {MemorySlashingStore} from "../../../src/stores/memory.js";
import {TimedSlashingStore} from "../../../src/stores/timedStore.js";
import {SignerErrorCode} from "../../../src/util/errors.js";
import {getMockLogger} from "../../utils/logger.js";
import {utf8} from "../../utils/roots.js";
import {StubSlashingStore} from "../../utils/stubStore.js";

describe("stores / TimedSlashingStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes reads and writes through and reports time samples", async () => {
    const samples: number[] = [];
    const store = new TimedSlashingStore(new MemorySlashingStore({nowMs: () => 42}), 100, getMockLogger(), (t) =>
      samples.push(t)
    );
    expect(await store.put("k", utf8("v"), null)).not.toBeNull();
    const read = await store.get("k");
    expect(read.serverTimeMs).toBe(42);
    expect(samples).toEqual([42]);
  });

  it("maps get errors to STORE_UNAVAILABLE without a sample", async () => {
    const stub = new StubSlashingStore();
    stub.getHook = async () => {
      throw Error("down");
    };
    const onSample = vi.fn();
    const store = new TimedSlashingStore(stub, 100, getMockLogger(), onSample);
    await expect(store.get("k")).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    expect(onSample).not.toHaveBeenCalled();
  });

  it("maps put errors to STORE_UNAVAILABLE", async () => {
    const stub = new StubSlashingStore();
    stub.putHook = async () => {
      throw Error("down");
    };
    const store = new TimedSlashingStore(stub, 100, getMockLogger());
    await expect(store.put("k", utf8("v"), null)).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });

  it.each([["get"], ["put"]] as const)("times out a hanging %s with STORE_UNAVAILABLE", async (op) => {
    const stub = new StubSlashingStore();
    stub.getHook = () => new Promise(() => {});
    stub.putHook = () => new Promise(() => {});
    const store = new TimedSlashingStore(stub, 100, getMockLogger());
    const p = op === "get" ? store.get("k") : store.put("k", utf8("v"), null);
    const assertion = expect(p).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it.each([[Number.NaN], [Number.POSITIVE_INFINITY]])("rejects an invalid server time %s", async (serverTimeMs) => {
    const stub = new StubSlashingStore();
    stub.getHook = async () => ({record: null, serverTimeMs});
    const store = new TimedSlashingStore(stub, 100, getMockLogger());
    await expect(store.get("k")).rejects.toMatchObject({code: SignerErrorCode.STORE_UNAVAILABLE});
  });
});
