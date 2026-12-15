import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {FileSlashingStore} from "../../../../src/slashingStore/stores/file.js";
import {fromUtf8, utf8} from "../../../utils/roots.js";
import {describeSlashingStore} from "../../../utils/storeSuites.js";

/**
 * A fake clock for the store's own waits: lock retries, the wait for a stale owner, heartbeats.
 * The file I/O stays real, and `setImmediate` stays real so that the event loop can finish it.
 */
function useFakeClock(): void {
  vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"]});
}

/** Gives file I/O that is under way the event-loop turns it needs, until `done`. No timer. */
async function fileIo(done: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await done())) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Runs to its end an operation whose only timers are its own sleeps. While it reads or writes no
 * timer is pending and this only yields; when it sleeps, the clock jumps to the end of the sleep.
 */
async function overSleeps<T>(operation: Promise<T>): Promise<T> {
  let settled = false;
  const outcome = operation.finally(() => {
    settled = true;
  });
  outcome.catch(() => {});
  await fileIo(() => {
    if (!settled && vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
    return settled;
  });
  return outcome;
}

describe("slashingStore / stores / FileSlashingStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "signer-file-store-"));
  });
  afterEach(async () => {
    vi.useRealTimers();
    await fs.rm(dir, {recursive: true, force: true});
  });

  describeSlashingStore("file", () => new FileSlashingStore({dir}));

  it("stores the value as the file content, one file per key", async () => {
    const store = new FileSlashingStore({dir});
    await store.put("block/0xaa", utf8('{"a":1}'), null);
    expect(await fs.readFile(path.join(dir, "block", "0xaa"), "utf8")).toBe('{"a":1}');
  });

  it("serverTimeMs comes from the injected clock", async () => {
    const store = new FileSlashingStore({dir, nowMs: () => 42});
    expect((await store.get("meta")).serverTimeMs).toBe(42);
  });

  it("survives a restart: a new instance reads the same record and version", async () => {
    const version = await new FileSlashingStore({dir}).put("meta", utf8("one"), null);
    const read = await new FileSlashingStore({dir}).get("meta");
    expect(fromUtf8(read.record?.value ?? new Uint8Array())).toBe("one");
    expect(read.record?.version).toBe(version);
  });

  it("leaves no lock or temp files behind", async () => {
    const store = new FileSlashingStore({dir});
    const v1 = await store.put("block/0xaa", utf8("one"), null);
    await store.put("block/0xaa", utf8("two"), v1);
    await store.put("block/0xaa", utf8("three"), v1); // refused
    expect(await fs.readdir(path.join(dir, "block"))).toEqual(["0xaa"]);
  });

  it("two instances on one directory: of concurrent creates exactly one wins", async () => {
    const a = new FileSlashingStore({dir});
    const b = new FileSlashingStore({dir});
    const results = await Promise.all([
      a.put("block/0xaa", utf8("a1"), null),
      b.put("block/0xaa", utf8("b1"), null),
      a.put("block/0xaa", utf8("a2"), null),
      b.put("block/0xaa", utf8("b2"), null),
    ]);
    expect(results.filter((v) => v !== null)).toHaveLength(1);
  });

  it("removes a lock left by a process that no longer exists", async () => {
    await fs.mkdir(path.join(dir, "block"), {recursive: true});
    // pid 2^31 - 1 cannot be a live process
    await fs.writeFile(path.join(dir, "block", "0xaa.lock"), "2147483647");
    const store = new FileSlashingStore({dir, lockTimeoutMs: 500});
    expect(await store.put("block/0xaa", utf8("one"), null)).not.toBeNull();
  });

  it("times out on a lock held by a live process", async () => {
    useFakeClock();
    await fs.mkdir(path.join(dir, "block"), {recursive: true});
    // pid 1 is always alive
    await fs.writeFile(path.join(dir, "block", "0xaa.lock"), "1");
    const store = new FileSlashingStore({dir, lockTimeoutMs: 50});
    await expect(overSleeps(store.put("block/0xaa", utf8("one"), null))).rejects.toThrow(/lock/);
  });

  describe("leftover locks", () => {
    // Found by killing a signer in the middle of writes: the key could never be written again
    it.each([
      ["an empty lock, old enough to be a leftover", "", true],
      ["garbage", "not a pid", true],
      ["a pid that does not exist", "2147483646", false],
      ["this process's pid from an earlier run", `${process.pid}`, false],
      ["this process's pid and another instance", `${process.pid} ${"ab".repeat(16)}`, false],
    ])("writes through %s", async (_name, content, old) => {
      const store = new FileSlashingStore({dir, lockTimeoutMs: 300});
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      const lock = path.join(dir, "block", "0xaa.lock");
      await fs.writeFile(lock, content);
      if (old) {
        const past = new Date(Date.now() - 60_000);
        await fs.utimes(lock, past, past);
      }
      expect(await store.put("block/0xaa", utf8("one"), null)).not.toBeNull();
      expect(await fs.readdir(path.join(dir, "block"))).toEqual(["0xaa"]);
    });

    it("waits for a fresh unreadable lock and for a live process's lock", async () => {
      useFakeClock();
      const store = new FileSlashingStore({dir, lockTimeoutMs: 150});
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      const lock = path.join(dir, "block", "0xaa.lock");
      // pid 1 always exists and is not this process
      for (const content of ["", "1"]) {
        await fs.writeFile(lock, content);
        await expect(overSleeps(store.put("block/0xaa", utf8("one"), null))).rejects.toThrow(
          "Timed out waiting for lock"
        );
      }
    });

    it("removes any foreign lock once it owns the directory", async () => {
      const store = new FileSlashingStore({dir, lockTimeoutMs: 150});
      await store.acquire();
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      for (const content of ["", "1", "1 other-instance"]) {
        await fs.writeFile(path.join(dir, "block", "0xaa.lock"), content);
        expect(
          await store.put("block/0xaa", utf8(content), (await store.get("block/0xaa")).record?.version ?? null)
        ).not.toBeNull();
      }
      await store.release();
    });
  });

  describe("directory ownership", () => {
    const fast = {heartbeatMs: 40, staleMs: 250};

    it("refuses a second store while the first is alive, and admits it after release", async () => {
      useFakeClock();
      const a = new FileSlashingStore({dir});
      const b = new FileSlashingStore({dir});
      await a.acquire(fast);
      const owner = path.join(dir, "owner.lock");
      const claimedAtMs = (await fs.stat(owner)).mtimeMs;
      // Same process, so the pid check cannot tell: only the heartbeat can
      const refused = b.acquire(fast);
      refused.catch(() => {});
      // `b` has read the claim and sleeps until it would be stale: its timer is pending next to `a`'s heartbeat
      await fileIo(() => vi.getTimerCount() === 2);
      // One heartbeat of `a`, written to the file
      vi.advanceTimersByTime(fast.heartbeatMs);
      await fileIo(async () => (await fs.stat(owner)).mtimeMs !== claimedAtMs);
      // The rest of `b`'s sleep
      while (vi.getTimerCount() === 2) vi.advanceTimersToNextTimer();
      await expect(refused).rejects.toThrow("is in use by another signer");
      await a.release();
      await b.acquire(fast);
      expect((await fs.readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
      await b.release();
      expect(await fs.readdir(dir)).toEqual([]);
    });

    it("takes over at once from a previous process that had this pid, as after a container restart", async () => {
      useFakeClock();
      await fs.mkdir(dir, {recursive: true});
      const os = await import("node:os");
      await fs.writeFile(
        path.join(dir, "owner.lock"),
        JSON.stringify({instanceId: "old", processId: "old-process", pid: process.pid, host: os.hostname()})
      );
      const store = new FileSlashingStore({dir});
      const started = Date.now();
      await overSleeps(store.acquire({heartbeatMs: 40, staleMs: 60_000}));
      expect(Date.now() - started).toBeLessThan(2000);
      await store.release();
    });

    it("is idempotent", async () => {
      const a = new FileSlashingStore({dir});
      await a.acquire(fast);
      await a.acquire(fast);
      await a.release();
      await a.release();
    });

    it("takes over from an owner that stopped refreshing", async () => {
      useFakeClock();
      await fs.mkdir(dir, {recursive: true});
      const owner = path.join(dir, "owner.lock");
      // Another host: liveness is only known from the heartbeat
      await fs.writeFile(owner, JSON.stringify({instanceId: "dead", processId: "p", pid: 1, host: "elsewhere"}));
      const store = new FileSlashingStore({dir});
      const started = Date.now();
      await overSleeps(store.acquire(fast));
      expect(Date.now() - started).toBeGreaterThanOrEqual(200);
      expect(JSON.parse(await fs.readFile(owner, "utf8")).pid).toBe(process.pid);
      await store.release();
    });

    it("takes over at once from a dead process on this host, and from an unreadable owner file after it goes stale", async () => {
      useFakeClock();
      await fs.mkdir(dir, {recursive: true});
      const owner = path.join(dir, "owner.lock");
      const os = await import("node:os");
      await fs.writeFile(
        owner,
        JSON.stringify({instanceId: "dead", processId: "p", pid: 2147483646, host: os.hostname()})
      );
      const a = new FileSlashingStore({dir});
      const started = Date.now();
      await overSleeps(a.acquire({heartbeatMs: 40, staleMs: 60_000}));
      expect(Date.now() - started).toBeLessThan(2000);
      await a.release();

      await fs.writeFile(owner, "{");
      const b = new FileSlashingStore({dir});
      await overSleeps(b.acquire(fast));
      await b.release();
    });

    it("reports the loss and refuses to write when another store takes the directory", async () => {
      useFakeClock();
      const a = new FileSlashingStore({dir});
      let lost = "";
      await a.acquire({...fast, onLost: (reason) => (lost = reason)});
      expect(await a.put("block/0xaa", utf8("one"), null)).not.toBeNull();
      // What a second signer does after deciding the first is dead
      await fs.writeFile(
        path.join(dir, "owner.lock"),
        JSON.stringify({instanceId: "other", processId: "p", pid: 7, host: "h"})
      );
      // The next heartbeat reads the file
      vi.advanceTimersByTime(fast.heartbeatMs);
      await fileIo(() => lost !== "");
      expect(lost).toBe("taken over by pid 7 on h");
      await expect(a.put("block/0xaa", utf8("two"), null)).rejects.toThrow("no longer owned");
      // It must not delete the new owner's claim on the way out
      await a.release();
      expect(await fs.readdir(dir)).toContain("owner.lock");
    });

    it("reports the loss when the owner file is deleted", async () => {
      useFakeClock();
      const a = new FileSlashingStore({dir});
      let lost = "";
      await a.acquire({...fast, onLost: (reason) => (lost = reason)});
      await fs.rm(path.join(dir, "owner.lock"));
      // The next heartbeat looks for the file
      vi.advanceTimersByTime(fast.heartbeatMs);
      await fileIo(() => lost !== "");
      expect(lost).toBe("owner file was removed");
    });
  });
});
