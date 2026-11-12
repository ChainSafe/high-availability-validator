import {describe, expect, it} from "vitest";
import {MemoryHistoryStore, MemorySlashingStore} from "../../../src/stores/memory.js";
import {fromUtf8, utf8} from "../../utils/roots.js";

describe("stores / MemorySlashingStore", () => {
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

describe("stores / MemoryHistoryStore", () => {
  it("append is create-only", async () => {
    const store = new MemoryHistoryStore();
    await store.append("a", utf8("1"));
    await expect(store.append("a", utf8("2"))).rejects.toThrow();
    expect(fromUtf8(await store.read("a"))).toBe("1");
  });

  it("lists names in ascending order", async () => {
    const store = new MemoryHistoryStore();
    for (const name of ["history/2", "history/10", "history/1"]) await store.append(name, utf8(name));
    expect(await Array.fromAsync(store.list())).toEqual(["history/1", "history/10", "history/2"]);
  });

  it("read of a missing name throws, remove deletes", async () => {
    const store = new MemoryHistoryStore();
    await expect(store.read("x")).rejects.toThrow();
    await store.append("x", utf8("1"));
    await store.remove("x");
    expect(await Array.fromAsync(store.list())).toEqual([]);
  });
});
