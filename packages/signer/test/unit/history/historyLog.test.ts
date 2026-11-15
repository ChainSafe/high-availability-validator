import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {
  HISTORY_CLOSE_FLUSH_TIMEOUT_MS,
  HISTORY_FLUSH_INTERVAL_MS,
  HISTORY_PRUNE_INTERVAL_MS,
} from "../../../src/constants.js";
import {HistoryLog, HistoryLogOptions} from "../../../src/history/historyLog.js";
import {HistoryEntry, InterchangeV5, segmentName} from "../../../src/history/segment.js";
import {HistoryStore} from "../../../src/stores/interface.js";
import {MemoryHistoryStore} from "../../../src/stores/memory.js";
import {deferred, flushMicrotasks} from "../../utils/defer.js";
import {getMockLogger} from "../../utils/logger.js";
import {PUBKEY_A, PUBKEY_B, fromUtf8, root, utf8} from "../../utils/roots.js";

const INSTANCE = "00112233445566ff";
const EPOCH_MS = 384_000; // 32 slots * 12 s

function blockEntry(slot: number, pubkey = PUBKEY_A): HistoryEntry {
  return {type: "block", pubkey, slot, signingRoot: root(1)};
}

describe("history / HistoryLog", () => {
  let store: MemoryHistoryStore;
  let epoch: number | null;
  let logger: ReturnType<typeof getMockLogger>;
  let dropped: ReturnType<typeof vi.fn<(value?: number) => void>>;
  let log: HistoryLog;

  function makeLog(overrides: Partial<HistoryLogOptions> = {}): HistoryLog {
    return new HistoryLog({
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

  async function segments(s: HistoryStore = store): Promise<{name: string; json: InterchangeV5}[]> {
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
    await log?.close();
    vi.useRealTimers();
  });

  it("flushes the buffer every HISTORY_FLUSH_INTERVAL_MS as one segment", async () => {
    log = makeLog();
    log.start();
    log.add(blockEntry(1));
    log.add(blockEntry(2, PUBKEY_B));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS - 1);
    expect(await segments()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const segs = await segments();
    expect(segs).toHaveLength(1);
    expect(segs[0].name).toBe(segmentName(100, INSTANCE, 0));
    expect(segs[0].json.metadata).toEqual({
      interchange_format_version: "5",
      genesis_validators_root: "0x" + "09".repeat(32),
    });
    expect(segs[0].json.data.map((d) => d.pubkey)).toEqual([PUBKEY_A, PUBKEY_B]);
    expect(log.size).toBe(0);
  });

  it("an empty buffer produces no segment", async () => {
    log = makeLog();
    log.start();
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS * 3);
    expect(await segments()).toHaveLength(0);
  });

  it("names use the current epoch at flush and a per-process sequence", async () => {
    log = makeLog();
    log.start();
    log.add(blockEntry(1));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    epoch = 101;
    log.add(blockEntry(2));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect((await segments()).map((s) => s.name)).toEqual([
      segmentName(100, INSTANCE, 0),
      segmentName(101, INSTANCE, 1),
    ]);
  });

  it("generates a random 16 hex char instance id by default", () => {
    const a = makeLog({instanceId: undefined});
    const b = makeLog({instanceId: undefined});
    expect(a.instanceId).toMatch(/^[0-9a-f]{16}$/);
    expect(a.instanceId).not.toBe(b.instanceId);
  });

  it("rejects invalid options", () => {
    expect(() => makeLog({retentionDays: -1})).toThrow();
    expect(() => makeLog({instanceId: "xyz"})).toThrow();
  });

  it("keeps entries after an append failure and merges them into the next segment", async () => {
    let fail = true;
    const failing: HistoryStore = {
      append: async (name, value) => {
        if (fail) throw Error("down");
        await store.append(name, value);
      },
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    log = makeLog({store: failing});
    log.start();
    log.add(blockEntry(1));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect(log.size).toBe(1);
    expect(logger.warn).toHaveBeenCalled();
    fail = false;
    log.add(blockEntry(2));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    const segs = await segments();
    expect(segs).toHaveLength(1);
    // retried with a new sequence number
    expect(segs[0].name).toBe(segmentName(100, INSTANCE, 1));
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["1", "2"]);
  });

  it("an append that hangs times out and is retried", async () => {
    let hang = true;
    const hanging: HistoryStore = {
      append: (name, value) => (hang ? new Promise(() => {}) : store.append(name, value)),
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    log = makeLog({store: hanging, storeTimeoutMs: 1000});
    log.start();
    log.add(blockEntry(1));
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS + 1000);
    expect(log.size).toBe(1);
    hang = false;
    await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
    expect(await segments()).toHaveLength(1);
  });

  it("drops the oldest entries above the max and counts them", async () => {
    log = makeLog({bufferMax: 3});
    for (let i = 1; i <= 5; i++) log.add(blockEntry(i));
    expect(log.size).toBe(3);
    expect(dropped).toHaveBeenCalledTimes(2);
    expect(dropped).toHaveBeenCalledWith(1);
    await log["flush"]();
    const segs = await segments();
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["3", "4", "5"]);
  });

  it("drops oldest when retried entries plus new ones exceed the max", async () => {
    let fail = true;
    const failing: HistoryStore = {
      append: async (name, value) => {
        if (fail) throw Error("down");
        await store.append(name, value);
      },
      list: () => store.list(),
      read: (name) => store.read(name),
      remove: (name) => store.remove(name),
    };
    log = makeLog({store: failing, bufferMax: 3});
    log.add(blockEntry(1));
    log.add(blockEntry(2));
    // append is in flight while two more entries arrive
    const flushing = log["flush"]();
    log.add(blockEntry(3));
    log.add(blockEntry(4));
    await flushing;
    expect(log.size).toBe(3);
    expect(dropped).toHaveBeenCalledWith(1);
    fail = false;
    await log["flush"]();
    const segs = await segments();
    expect(segs[0].json.data[0].signed_blocks.map((b) => b.slot)).toEqual(["2", "3", "4"]);
  });

  it("concurrent flush calls write each entry once", async () => {
    const gate = deferred<void>();
    const append = vi.fn(async (name: string, value: Uint8Array) => {
      await gate.promise;
      await store.append(name, value);
    });
    log = makeLog({store: {...wrap(store), append}});
    log.add(blockEntry(1));
    const p1 = log["flush"]();
    const p2 = log["flush"]();
    gate.resolve();
    await Promise.all([p1, p2]);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it("skips a flush when no store time is known, keeping entries", async () => {
    epoch = null;
    log = makeLog();
    log.add(blockEntry(1));
    await log["flush"]();
    expect(log.size).toBe(1);
    expect(await segments()).toHaveLength(0);
  });

  describe("close", () => {
    it("does one final flush and stops timers", async () => {
      log = makeLog();
      log.start();
      log.add(blockEntry(1));
      await log.close();
      expect(await segments()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      // adds after close are ignored
      log.add(blockEntry(2));
      expect(log.size).toBe(0);
    });

    it("waits for an in-flight flush, then flushes what arrived meanwhile", async () => {
      const gate = deferred<void>();
      let first = true;
      const append = vi.fn(async (name: string, value: Uint8Array) => {
        if (first) {
          first = false;
          await gate.promise;
        }
        await store.append(name, value);
      });
      log = makeLog({store: {...wrap(store), append}});
      log.add(blockEntry(1));
      log.start();
      await vi.advanceTimersByTimeAsync(HISTORY_FLUSH_INTERVAL_MS);
      expect(append).toHaveBeenCalledTimes(1);
      log.add(blockEntry(2));
      let closed = false;
      const closing = log.close().then(() => {
        closed = true;
      });
      await flushMicrotasks();
      expect(closed).toBe(false);
      gate.resolve();
      await closing;
      expect(append).toHaveBeenCalledTimes(2);
      expect(await segments()).toHaveLength(2);
    });

    it(`final flush is bounded by ${HISTORY_CLOSE_FLUSH_TIMEOUT_MS} ms`, async () => {
      const hanging: HistoryStore = {...wrap(store), append: () => new Promise(() => {})};
      log = makeLog({store: hanging, storeTimeoutMs: 60_000});
      log.add(blockEntry(1));
      let closed = false;
      const closing = log.close().then(() => {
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
      log = makeLog();
      log.add(blockEntry(1));
      await Promise.all([log.close(), log.close()]);
      expect(await segments()).toHaveLength(1);
    });
  });

  describe("retention prune", () => {
    async function seed(epochs: number[]): Promise<void> {
      let seq = 0;
      for (const e of epochs) await store.append(segmentName(e, "aaaaaaaaaaaaaaaa", seq++), utf8("{}"));
    }

    it("retentionDays = 0 keeps everything and starts no prune timer", async () => {
      await seed([1, 2, 3]);
      log = makeLog({retentionDays: 0});
      log.start();
      expect(vi.getTimerCount()).toBe(1);
      await log["prune"]();
      expect(await Array.fromAsync(store.list())).toHaveLength(3);
    });

    it("removes segments with epoch < currentEpoch - retentionEpochs every HISTORY_PRUNE_INTERVAL_MS", async () => {
      // 1 day = 225 epochs of 384 s
      epoch = 1000;
      await seed([700, 774, 775, 776, 900]);
      log = makeLog({retentionDays: 1});
      log.start();
      await vi.advanceTimersByTimeAsync(HISTORY_PRUNE_INTERVAL_MS - 1);
      expect(await Array.fromAsync(store.list())).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(1);
      const remaining = await Array.fromAsync(store.list());
      // min epoch = 1000 - 225 = 775: 700 and 774 removed, 775 kept
      expect(remaining).toEqual([
        segmentName(775, "aaaaaaaaaaaaaaaa", 2),
        segmentName(776, "aaaaaaaaaaaaaaaa", 3),
        segmentName(900, "aaaaaaaaaaaaaaaa", 4),
      ]);
    });

    it("rounds the retention up to whole epochs", async () => {
      epoch = 1000;
      // 0.01 day = 864 s = 2.25 epochs → 3 epochs; min epoch 997
      await seed([996, 997]);
      log = makeLog({retentionDays: 0.01});
      await log["prune"]();
      expect(await Array.fromAsync(store.list())).toEqual([segmentName(997, "aaaaaaaaaaaaaaaa", 1)]);
    });

    it("stops listing at the first segment inside the retention", async () => {
      epoch = 1000;
      await seed([1, 2, 999, 1000]);
      const seen: string[] = [];
      const listing: HistoryStore = {
        ...wrap(store),
        list: async function* () {
          for await (const name of store.list()) {
            seen.push(name);
            yield name;
          }
        },
      };
      log = makeLog({store: listing, retentionDays: 1});
      await log["prune"]();
      expect(seen).toHaveLength(3);
      expect(await Array.fromAsync(store.list())).toHaveLength(2);
    });

    it("never removes names that are not segments", async () => {
      epoch = 1000;
      await store.append("history/README", utf8("x"));
      await seed([1]);
      log = makeLog({retentionDays: 1});
      await log["prune"]();
      expect(await Array.fromAsync(store.list())).toEqual(["history/README"]);
    });

    it("a prune failure is logged and does not reject", async () => {
      const failing: HistoryStore = {
        ...wrap(store),
        remove: async () => {
          throw Error("denied");
        },
      };
      epoch = 1000;
      await seed([1]);
      log = makeLog({store: failing, retentionDays: 1});
      await expect(log["prune"]()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalled();
    });
  });
});

function wrap(store: HistoryStore): HistoryStore {
  return {
    append: (name, value) => store.append(name, value),
    list: () => store.list(),
    read: (name) => store.read(name),
    remove: (name) => store.remove(name),
  };
}
