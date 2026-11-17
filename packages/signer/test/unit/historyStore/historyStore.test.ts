import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {SLOTS_PER_EPOCH} from "@lodestar/params";
import {
  HISTORY_CLOSE_FLUSH_TIMEOUT_MS,
  HISTORY_FLUSH_INTERVAL_MS,
  HISTORY_PRUNE_INTERVAL_MS,
} from "../../../src/constants.js";
import {HistoryStore, HistoryStoreOptions} from "../../../src/historyStore/historyStore.js";
import {IHistoryStore} from "../../../src/historyStore/interface.js";
import {HistoryEntry, InterchangeV5, segmentName} from "../../../src/historyStore/segment.js";
import {MemoryHistoryStore} from "../../../src/historyStore/stores/memory.js";
import {deferred, flushMicrotasks} from "../../utils/defer.js";
import {getMockLogger} from "../../utils/logger.js";
import {PUBKEY_A, PUBKEY_B, fromUtf8, root, utf8} from "../../utils/roots.js";

const INSTANCE = "00112233445566ff";
const EPOCH_MS = 384_000; // 32 slots * 12 s

function blockEntry(slot: number, pubkey = PUBKEY_A): HistoryEntry {
  return {type: "block", pubkey, slot, signingRoot: root(1)};
}

function attestationEntry(targetEpoch: number, pubkey = PUBKEY_A): HistoryEntry {
  return {type: "attestation", pubkey, sourceEpoch: targetEpoch - 1, targetEpoch, signingRoot: root(2)};
}

describe("historyStore / HistoryStore", () => {
  let store: MemoryHistoryStore;
  let epoch: number | null;
  let logger: ReturnType<typeof getMockLogger>;
  let dropped: ReturnType<typeof vi.fn<(value?: number) => void>>;
  let historyStore: HistoryStore;

  function makeHistoryStore(overrides: Partial<HistoryStoreOptions> = {}): HistoryStore {
    return new HistoryStore({
      store,
      retentionDays: 0,
      genesisValidatorsRoot: root(9),
      currentEpoch: () => epoch,
      epochDurationMs: EPOCH_MS,
      storeTimeoutMs: 2000,
      logger,
      metrics: {historyDroppedTotal: {inc: dropped}},
      instanceId: INSTANCE,
      ...overrides,
    });
  }

  async function segments(s: IHistoryStore = store): Promise<{name: string; json: InterchangeV5}[]> {
    const out: {name: string; json: InterchangeV5}[] = [];
    for await (const name of s.list()) out.push({name, json: JSON.parse(fromUtf8(await s.read(name)))});
    return out;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    store = new MemoryHistoryStore();
    epoch = 100;
    logger = getMockLogger();
    dropped = vi.fn<(value?: number) => void>();
  });

  afterEach(async () => {
    await historyStore?.close();
    vi.useRealTimers();
  });

  it("flushes the buffer every HISTORY_FLUSH_INTERVAL_MS, one segment per epoch", async () => {
    historyStore = makeHistoryStore();
    historyStore.start();
    historyStore.add(blockEntry(1));
    historyStore.add(blockEntry(2, PUBKEY_B));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS - 1);
    expect(await segments()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const segs = await segments();
    expect(segs).toHaveLength(1);
    expect(segs[0].name).toBe(segmentName(0, INSTANCE, 0));
    expect(segs[0].json.metadata).toEqual({
      interchange_format_version: "5",
      genesis_validators_root: "0x" + "09".repeat(32),
    });
    expect(segs[0].json.data.map((d) => d.pubkey)).toEqual([PUBKEY_A, PUBKEY_B]);
    expect(historyStore.size).toBe(0);
  });

  it("an empty buffer produces no segment", async () => {
    historyStore = makeHistoryStore();
    historyStore.start();
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS * 3);
    expect(await segments()).toHaveLength(0);
  });

  it("names use the epoch of the entries and a sequence that starts at 0 in every epoch", async () => {
    historyStore = makeHistoryStore();
    historyStore.start();
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 7));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    historyStore.add(attestationEntry(8));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect((await segments()).map((s) => s.name)).toEqual([segmentName(7, INSTANCE, 0), segmentName(8, INSTANCE, 0)]);
  });

  it("the sequence counts up within an epoch across flushes", async () => {
    historyStore = makeHistoryStore();
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 4));
    await historyStore["flush"]();
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 5));
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 4 + 1));
    await historyStore["flush"]();
    expect((await segments()).map((s) => s.name)).toEqual([
      segmentName(4, INSTANCE, 0),
      segmentName(4, INSTANCE, 1),
      segmentName(5, INSTANCE, 0),
    ]);
  });

  it("splits a buffer that spans epochs, whatever the order entries were added in", async () => {
    historyStore = makeHistoryStore();
    // newest first, epochs interleaved
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 3 + 5));
    historyStore.add(attestationEntry(2));
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 3 + 1));
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 2));
    await historyStore["flush"]();
    const segs = await segments();
    expect(segs.map((s) => s.name)).toEqual([segmentName(2, INSTANCE, 0), segmentName(3, INSTANCE, 0)]);
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual([String(SLOTS_PER_EPOCH * 2)]);
    expect(segs[0].json.data[0].signed_attestations.map((a) => a.target_epoch)).toEqual(["2"]);
    expect(segs[1].json.data[0].signed_blocks.map((b) => b.slot)).toEqual([
      String(SLOTS_PER_EPOCH * 3 + 1),
      String(SLOTS_PER_EPOCH * 3 + 5),
    ]);
  });

  it("stops at the first failed epoch and keeps the unwritten epochs for the next flush", async () => {
    let failEpoch: number | null = 2;
    const append = vi.fn(async (epoch: number, instanceId: string, value: Uint8Array) => {
      if (epoch === failEpoch) throw Error("down");
      return store.append(epoch, instanceId, value);
    });
    historyStore = makeHistoryStore({store: {...wrap(store), append}});
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 3));
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 1));
    historyStore.add(blockEntry(SLOTS_PER_EPOCH * 2));
    await historyStore["flush"]();
    // epoch 1 written, epoch 2 failed, epoch 3 not attempted
    expect(append).toHaveBeenCalledTimes(2);
    expect(historyStore.size).toBe(2);
    failEpoch = null;
    await historyStore["flush"]();
    expect((await segments()).map((s) => s.name)).toEqual([
      segmentName(1, INSTANCE, 0),
      segmentName(2, INSTANCE, 0),
      segmentName(3, INSTANCE, 0),
    ]);
  });

  it("generates a random 16 hex char instance id by default", () => {
    const a = makeHistoryStore({instanceId: undefined});
    const b = makeHistoryStore({instanceId: undefined});
    expect(a.instanceId).toMatch(/^[0-9a-f]{16}$/);
    expect(a.instanceId).not.toBe(b.instanceId);
  });

  it("rejects invalid options", () => {
    expect(() => makeHistoryStore({retentionDays: -1})).toThrow();
    expect(() => makeHistoryStore({instanceId: "xyz"})).toThrow();
  });

  it("keeps entries after an append failure and merges them into the next segment", async () => {
    let fail = true;
    const failing: IHistoryStore = {
      append: async (epoch, instanceId, value) => {
        if (fail) throw Error("down");
        return store.append(epoch, instanceId, value);
      },
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    historyStore = makeHistoryStore({store: failing});
    historyStore.start();
    historyStore.add(blockEntry(1));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect(historyStore.size).toBe(1);
    expect(logger.warn).toHaveBeenCalled();
    fail = false;
    historyStore.add(blockEntry(2));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    const segs = await segments();
    expect(segs).toHaveLength(1);
    // the failed append used no sequence number
    expect(segs[0].name).toBe(segmentName(0, INSTANCE, 0));
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["1", "2"]);
  });

  it("an append that hangs times out and is retried", async () => {
    let hang = true;
    const hanging: IHistoryStore = {
      append: (epoch, instanceId, value) => (hang ? new Promise(() => {}) : store.append(epoch, instanceId, value)),
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    historyStore = makeHistoryStore({store: hanging, storeTimeoutMs: 1000});
    historyStore.start();
    historyStore.add(blockEntry(1));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS + 1000);
    expect(historyStore.size).toBe(1);
    hang = false;
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect(await segments()).toHaveLength(1);
  });

  it("drops the oldest entries above the max and counts them", async () => {
    historyStore = makeHistoryStore({bufferMax: 3});
    for (let i = 1; i <= 5; i++) historyStore.add(blockEntry(i));
    expect(historyStore.size).toBe(3);
    expect(dropped).toHaveBeenCalledTimes(2);
    expect(dropped).toHaveBeenCalledWith(1);
    await historyStore["flush"]();
    const segs = await segments();
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["3", "4", "5"]);
  });

  it("drops oldest when retried entries plus new ones exceed the max", async () => {
    let fail = true;
    const failing: IHistoryStore = {
      append: async (epoch, instanceId, value) => {
        if (fail) throw Error("down");
        return store.append(epoch, instanceId, value);
      },
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    historyStore = makeHistoryStore({store: failing, bufferMax: 3});
    historyStore.add(blockEntry(1));
    historyStore.add(blockEntry(2));
    // append is in flight while two more entries arrive
    const flushing = historyStore["flush"]();
    historyStore.add(blockEntry(3));
    historyStore.add(blockEntry(4));
    await flushing;
    expect(historyStore.size).toBe(3);
    expect(dropped).toHaveBeenCalledWith(1);
    fail = false;
    await historyStore["flush"]();
    const segs = await segments();
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["2", "3", "4"]);
  });

  it("concurrent flush calls write each entry once", async () => {
    const gate = deferred<void>();
    const append = vi.fn(async (epoch: number, instanceId: string, value: Uint8Array) => {
      await gate.promise;
      return store.append(epoch, instanceId, value);
    });
    historyStore = makeHistoryStore({store: {...wrap(store), append}});
    historyStore.add(blockEntry(1));
    const p1 = historyStore["flush"]();
    const p2 = historyStore["flush"]();
    gate.resolve();
    await Promise.all([p1, p2]);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it("flushes without a store time: names come from the entries", async () => {
    epoch = null;
    historyStore = makeHistoryStore();
    historyStore.add(blockEntry(1));
    await historyStore["flush"]();
    expect(historyStore.size).toBe(0);
    expect((await segments()).map((s) => s.name)).toEqual([segmentName(0, INSTANCE, 0)]);
  });

  it("a flush during a failing flush is skipped, keeping entries in order", async () => {
    const gate = deferred<void>();
    let fail = true;
    const append = vi.fn(async (epoch: number, instanceId: string, value: Uint8Array) => {
      if (fail) {
        await gate.promise;
        throw Error("down");
      }
      return store.append(epoch, instanceId, value);
    });
    historyStore = makeHistoryStore({store: {...wrap(store), append}});
    historyStore.add(blockEntry(1));
    historyStore.add(blockEntry(2));
    const p1 = historyStore["flush"]();
    historyStore.add(blockEntry(3));
    historyStore.add(blockEntry(4));
    const p2 = historyStore["flush"]();
    gate.resolve();
    await Promise.all([p1, p2]);
    expect(append).toHaveBeenCalledTimes(1);
    fail = false;
    await historyStore["flush"]();
    const segs = await segments();
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["1", "2", "3", "4"]);
  });

  describe("close", () => {
    it("does one final flush and stops timers", async () => {
      historyStore = makeHistoryStore();
      historyStore.start();
      historyStore.add(blockEntry(1));
      await historyStore.close();
      expect(await segments()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      // adds after close are ignored
      historyStore.add(blockEntry(2));
      expect(historyStore.size).toBe(0);
    });

    it("waits for an in-flight flush, then flushes what arrived meanwhile", async () => {
      const gate = deferred<void>();
      let first = true;
      const append = vi.fn(async (epoch: number, instanceId: string, value: Uint8Array) => {
        if (first) {
          first = false;
          await gate.promise;
        }
        return store.append(epoch, instanceId, value);
      });
      historyStore = makeHistoryStore({store: {...wrap(store), append}});
      historyStore.add(blockEntry(1));
      historyStore.start();
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
      expect(append).toHaveBeenCalledTimes(1);
      historyStore.add(blockEntry(2));
      let closed = false;
      const closing = historyStore.close().then(() => {
        closed = true;
      });
      await flushMicrotasks();
      expect(closed).toBe(false);
      gate.resolve();
      await closing;
      expect(append).toHaveBeenCalledTimes(2);
      expect(await segments()).toHaveLength(2);
    });

    it("waits for a flush that outlasted a timer tick", async () => {
      const gate = deferred<void>();
      const append = vi.fn(async (epoch: number, instanceId: string, value: Uint8Array) => {
        await gate.promise;
        return store.append(epoch, instanceId, value);
      });
      historyStore = makeHistoryStore({store: {...wrap(store), append}, storeTimeoutMs: 60_000});
      historyStore.add(blockEntry(1));
      historyStore.start();
      // second tick fires while the first flush is still in flight
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS * 2);
      expect(append).toHaveBeenCalledTimes(1);
      let closed = false;
      const closing = historyStore.close().then(() => {
        closed = true;
      });
      await flushMicrotasks();
      expect(closed).toBe(false);
      gate.resolve();
      await closing;
      expect(await segments()).toHaveLength(1);
    });

    it(`final flush is bounded by ${HISTORY_CLOSE_FLUSH_TIMEOUT_MS} ms`, async () => {
      const hanging: IHistoryStore = {...wrap(store), append: () => new Promise(() => {})};
      historyStore = makeHistoryStore({store: hanging, storeTimeoutMs: 60_000});
      historyStore.add(blockEntry(1));
      let closed = false;
      const closing = historyStore.close().then(() => {
        closed = true;
      });
      await vi.advanceTimersByTimeAsync(HISTORY_CLOSE_FLUSH_TIMEOUT_MS - 1);
      expect(closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await closing;
      expect(closed).toBe(true);
      expect(logger.warn).toHaveBeenCalled();
    });

    it("is idempotent", async () => {
      historyStore = makeHistoryStore();
      historyStore.add(blockEntry(1));
      await Promise.all([historyStore.close(), historyStore.close()]);
      expect(await segments()).toHaveLength(1);
    });
  });

  describe("retention prune", () => {
    async function seed(epochs: number[]): Promise<void> {
      for (const e of epochs) await store.append(e, "aaaaaaaaaaaaaaaa", utf8("{}"));
    }

    it("retentionDays = 0 keeps everything and starts no prune timer", async () => {
      await seed([1, 2, 3]);
      historyStore = makeHistoryStore({retentionDays: 0});
      historyStore.start();
      expect(vi.getTimerCount()).toBe(1);
      await historyStore["prune"]();
      expect(await Array.fromAsync(store.list())).toHaveLength(3);
    });

    it("removes segments with epoch < currentEpoch - retentionEpochs every HISTORY_PRUNE_INTERVAL_MS", async () => {
      // 1 day = 225 epochs of 384 s
      epoch = 1000;
      await seed([700, 774, 775, 776, 900]);
      historyStore = makeHistoryStore({retentionDays: 1});
      historyStore.start();
      await vi.advanceTimersByTimeAsync(HISTORY_PRUNE_INTERVAL_MS - 1);
      expect(await Array.fromAsync(store.list())).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(1);
      const remaining = await Array.fromAsync(store.list());
      // min epoch = 1000 - 225 = 775: 700 and 774 removed, 775 kept
      expect(remaining).toEqual([
        segmentName(775, "aaaaaaaaaaaaaaaa", 0),
        segmentName(776, "aaaaaaaaaaaaaaaa", 0),
        segmentName(900, "aaaaaaaaaaaaaaaa", 0),
      ]);
    });

    it("rounds the retention up to whole epochs", async () => {
      epoch = 1000;
      // 0.01 day = 864 s = 2.25 epochs → 3 epochs; min epoch 997
      await seed([996, 997]);
      historyStore = makeHistoryStore({retentionDays: 0.01});
      await historyStore["prune"]();
      expect(await Array.fromAsync(store.list())).toEqual([segmentName(997, "aaaaaaaaaaaaaaaa", 0)]);
    });

    it("stops listing at the first segment inside the retention", async () => {
      epoch = 1000;
      await seed([1, 2, 999, 1000]);
      const seen: string[] = [];
      const listing: IHistoryStore = {
        ...wrap(store),
        list: async function* () {
          for await (const name of store.list()) {
            seen.push(name);
            yield name;
          }
        },
      };
      historyStore = makeHistoryStore({store: listing, retentionDays: 1});
      await historyStore["prune"]();
      expect(seen).toHaveLength(3);
      expect(await Array.fromAsync(store.list())).toHaveLength(2);
    });

    it("never removes names that are not segments", async () => {
      epoch = 1000;
      store = new MemoryHistoryStore([["history/README", utf8("x")]]);
      await seed([1]);
      historyStore = makeHistoryStore({retentionDays: 1});
      await historyStore["prune"]();
      expect(await Array.fromAsync(store.list())).toEqual(["history/README"]);
    });

    it("a prune failure is logged and does not reject", async () => {
      const failing: IHistoryStore = {
        ...wrap(store),
        remove: async () => {
          throw Error("denied");
        },
      };
      epoch = 1000;
      await seed([1]);
      historyStore = makeHistoryStore({store: failing, retentionDays: 1});
      await expect(historyStore["prune"]()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalled();
    });
  });
});

function wrap(store: IHistoryStore): IHistoryStore {
  return {
    append: (epoch, instanceId, value) => store.append(epoch, instanceId, value),
    list: () => store.list(),
    read: (name) => store.read(name),
    remove: (name) => store.remove(name),
  };
}
