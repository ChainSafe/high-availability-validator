import {describe, expect, it} from "vitest";
import {segmentName} from "../../../src/history/segment.js";
import {MemoryHistoryStore, MemorySlashingStore} from "../../../src/slashingStore/memory.js";
import {fromUtf8, utf8} from "../../utils/roots.js";

describe("slashingStore / MemorySlashingStore", () => {
  it("get of an absent key returns null with server time", async () => {
    const store = new MemorySlashingStore({nowMs: () => 1234});
    await expect(store.get("k")).resolves.toEqual({record: null, serverTimeMs: 1234});
  });

  it("create-only put succeeds once", async () => {
    const store = new MemorySlashingStore();
    const v1 = await store.put("k", utf8("a"), null);
    expect(v1).not.toBeNull();
    expect(await store.put("k", utf8("b"), null)).toBeNull();
    const read = await store.get("k");
    expect(read.record?.version).toBe(v1);
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("a");
  });

  it("conditional put requires the current version", async () => {
    const store = new MemorySlashingStore();
    const v1 = await store.put("k", utf8("a"), null);
    if (v1 === null) throw Error("put failed");
    const v2 = await store.put("k", utf8("b"), v1);
    expect(v2).not.toBeNull();
    expect(v2).not.toBe(v1);
    expect(await store.put("k", utf8("c"), v1)).toBeNull();
    expect(await store.put("absent", utf8("c"), v1)).toBeNull();
    const read = await store.get("k");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("b");
  });

  it("copies values", async () => {
    const store = new MemorySlashingStore();
    const value = utf8("a");
    await store.put("k", value, null);
    value[0] = 0;
    const read = await store.get("k");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("a");
  });
});

describe("slashingStore / MemoryHistoryStore", () => {
  const A = "aaaaaaaaaaaaaaaa";
  const B = "bbbbbbbbbbbbbbbb";

  it("append names the next segment of an epoch and instance, starting at 0", async () => {
    const store = new MemoryHistoryStore();
    expect(await store.append(7, A, utf8("1"))).toBe(segmentName(7, A, 0));
    expect(await store.append(7, A, utf8("2"))).toBe(segmentName(7, A, 1));
    // another instance and another epoch count on their own
    expect(await store.append(7, B, utf8("3"))).toBe(segmentName(7, B, 0));
    expect(await store.append(8, A, utf8("4"))).toBe(segmentName(8, A, 0));
    expect(fromUtf8(await store.read(segmentName(7, A, 1)))).toBe("2");
  });

  it("append continues after the highest existing sequence and never overwrites", async () => {
    const store = new MemoryHistoryStore([[segmentName(7, A, 4), utf8("old")]]);
    expect(await store.append(7, A, utf8("new"))).toBe(segmentName(7, A, 5));
    expect(fromUtf8(await store.read(segmentName(7, A, 4)))).toBe("old");
  });

  it("lists names in ascending order", async () => {
    const store = new MemoryHistoryStore();
    for (const epoch of [2, 10, 1]) await store.append(epoch, A, utf8("x"));
    expect(await Array.fromAsync(store.list())).toEqual([
      segmentName(1, A, 0),
      segmentName(2, A, 0),
      segmentName(10, A, 0),
    ]);
  });

  it("read of a missing name throws, remove deletes", async () => {
    const store = new MemoryHistoryStore();
    await expect(store.read("x")).rejects.toThrow();
    const name = await store.append(1, A, utf8("1"));
    await store.remove(name);
    expect(await Array.fromAsync(store.list())).toEqual([]);
  });
});
