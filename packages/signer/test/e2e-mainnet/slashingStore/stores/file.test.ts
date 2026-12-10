import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {FileSlashingStore} from "../../../../src/slashingStore/stores/file.js";
import {utf8} from "../../../utils/roots.js";

describe("slashingStore / stores / FileSlashingStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "signer-file-store-"));
  });
  afterEach(async () => {
    await fs.rm(dir, {recursive: true, force: true});
  });

  it("times out on a lock held by a live process", async () => {
    await fs.mkdir(path.join(dir, "block"), {recursive: true});
    // pid 1 is always alive
    await fs.writeFile(path.join(dir, "block", "0xaa.lock"), "1");
    const store = new FileSlashingStore({dir, lockTimeoutMs: 50});
    await expect(store.put("block/0xaa", utf8("one"), null)).rejects.toThrow(/lock/);
  });

  describe("leftover locks", () => {
    it("waits for a fresh unreadable lock and for a live process's lock", async () => {
      const store = new FileSlashingStore({dir, lockTimeoutMs: 150});
      await fs.mkdir(path.join(dir, "block"), {recursive: true});
      const lock = path.join(dir, "block", "0xaa.lock");
      // pid 1 always exists and is not this process
      for (const content of ["", "1"]) {
        await fs.writeFile(lock, content);
        await expect(store.put("block/0xaa", utf8("one"), null)).rejects.toThrow("Timed out waiting for lock");
      }
    });
  });

  describe("directory ownership", () => {
    const fast = {heartbeatMs: 40, staleMs: 250};

    it("refuses a second store while the first is alive, and admits it after release", async () => {
      const a = new FileSlashingStore({dir});
      const b = new FileSlashingStore({dir});
      await a.acquire(fast);
      // Same process, so the pid check cannot tell: only the heartbeat can
      await expect(b.acquire(fast)).rejects.toThrow("is in use by another signer");
      await a.release();
      await b.acquire(fast);
      expect((await fs.readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
      await b.release();
      expect(await fs.readdir(dir)).toEqual([]);
    });

    it("takes over at once from a previous process that had this pid, as after a container restart", async () => {
      await fs.mkdir(dir, {recursive: true});
      const os = await import("node:os");
      await fs.writeFile(
        path.join(dir, "owner.lock"),
        JSON.stringify({instanceId: "old", processId: "old-process", pid: process.pid, host: os.hostname()})
      );
      const store = new FileSlashingStore({dir});
      const started = Date.now();
      await store.acquire({heartbeatMs: 40, staleMs: 60_000});
      expect(Date.now() - started).toBeLessThan(2000);
      await store.release();
    });

    it("takes over from an owner that stopped refreshing", async () => {
      await fs.mkdir(dir, {recursive: true});
      const owner = path.join(dir, "owner.lock");
      // Another host: liveness is only known from the heartbeat
      await fs.writeFile(owner, JSON.stringify({instanceId: "dead", processId: "p", pid: 1, host: "elsewhere"}));
      const store = new FileSlashingStore({dir});
      const started = Date.now();
      await store.acquire(fast);
      expect(Date.now() - started).toBeGreaterThanOrEqual(200);
      expect(JSON.parse(await fs.readFile(owner, "utf8")).pid).toBe(process.pid);
      await store.release();
    });

    it("takes over at once from a dead process on this host, and from an unreadable owner file after it goes stale", async () => {
      await fs.mkdir(dir, {recursive: true});
      const owner = path.join(dir, "owner.lock");
      const os = await import("node:os");
      await fs.writeFile(
        owner,
        JSON.stringify({instanceId: "dead", processId: "p", pid: 2147483646, host: os.hostname()})
      );
      const a = new FileSlashingStore({dir});
      const started = Date.now();
      await a.acquire({heartbeatMs: 40, staleMs: 60_000});
      expect(Date.now() - started).toBeLessThan(2000);
      await a.release();

      await fs.writeFile(owner, "{");
      const b = new FileSlashingStore({dir});
      await b.acquire(fast);
      await b.release();
    });

    it("reports the loss and refuses to write when another store takes the directory", async () => {
      const a = new FileSlashingStore({dir});
      let lost = "";
      await a.acquire({...fast, onLost: (reason) => (lost = reason)});
      expect(await a.put("block/0xaa", utf8("one"), null)).not.toBeNull();
      // What a second signer does after deciding the first is dead
      await fs.writeFile(
        path.join(dir, "owner.lock"),
        JSON.stringify({instanceId: "other", processId: "p", pid: 7, host: "h"})
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(lost).toBe("taken over by pid 7 on h");
      await expect(a.put("block/0xaa", utf8("two"), null)).rejects.toThrow("no longer owned");
      // It must not delete the new owner's claim on the way out
      await a.release();
      expect(await fs.readdir(dir)).toContain("owner.lock");
    });

    it("reports the loss when the owner file is deleted", async () => {
      const a = new FileSlashingStore({dir});
      let lost = "";
      await a.acquire({...fast, onLost: (reason) => (lost = reason)});
      await fs.rm(path.join(dir, "owner.lock"));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(lost).toBe("owner file was removed");
    });
  });
});
