import {describe, expect, it, vi} from "vitest";
import {KeyedLock} from "../../../src/util/keyedLock.js";
import {deferred, flushMicrotasks} from "../../utils/defer.js";

describe("util / KeyedLock", () => {
  it("serialises calls for the same key in call order", async () => {
    const lock = new KeyedLock();
    const events: string[] = [];
    const d1 = deferred<void>();
    const d2 = deferred<void>();

    const p1 = lock.run("a", async () => {
      events.push("start1");
      await d1.promise;
      events.push("end1");
    });
    const p2 = lock.run("a", async () => {
      events.push("start2");
      await d2.promise;
      events.push("end2");
    });

    await flushMicrotasks();
    expect(events).toEqual(["start1"]);
    d2.resolve();
    await flushMicrotasks();
    expect(events).toEqual(["start1"]);
    d1.resolve();
    await Promise.all([p1, p2]);
    expect(events).toEqual(["start1", "end1", "start2", "end2"]);
    expect(lock.size).toBe(0);
  });

  it("runs different keys concurrently", async () => {
    const lock = new KeyedLock();
    const events: string[] = [];
    const d1 = deferred<void>();

    const p1 = lock.run("a", async () => {
      events.push("startA");
      await d1.promise;
      events.push("endA");
    });
    const p2 = lock.run("b", async () => {
      events.push("startB");
      events.push("endB");
    });

    await p2;
    expect(events).toEqual(["startA", "startB", "endB"]);
    d1.resolve();
    await p1;
  });

  it("releases the lock when fn rejects", async () => {
    const lock = new KeyedLock();
    await expect(
      lock.run("a", async () => {
        throw new Error("fail");
      })
    ).rejects.toThrow("fail");
    await expect(lock.run("a", async () => 5)).resolves.toBe(5);
    expect(lock.size).toBe(0);
  });

  it("third waiter runs after the second even if the first rejects", async () => {
    const lock = new KeyedLock();
    const order: number[] = [];
    const d1 = deferred<void>();
    const p1 = lock.run("a", async () => {
      await d1.promise;
      order.push(1);
      throw new Error("x");
    });
    const p2 = lock.run("a", async () => {
      order.push(2);
    });
    const p3 = lock.run("a", async () => {
      order.push(3);
    });
    d1.resolve();
    await expect(p1).rejects.toThrow("x");
    await Promise.all([p2, p3]);
    expect(order).toEqual([1, 2, 3]);
  });

  it("reports the depth per key", async () => {
    const lock = new KeyedLock();
    const d1 = deferred<void>();
    const p1 = lock.run("a", () => d1.promise);
    const p2 = lock.run("a", async () => {});
    const p3 = lock.run("b", async () => {});

    expect(lock.depth("a")).toBe(2);
    expect(lock.depth("b")).toBe(1);
    expect(lock.depth("c")).toBe(0);
    expect(lock.size).toBe(2);

    await p3;
    expect(lock.depth("b")).toBe(0);
    d1.resolve();
    await p1;
    expect(lock.depth("a")).toBe(1);
    await p2;
    expect(lock.depth("a")).toBe(0);
    expect(lock.size).toBe(0);
  });

  it("reports key count, queue depth and wait time", async () => {
    const lockKeys = {set: vi.fn<(value: number) => void>()};
    const lockQueueDepth = {observe: vi.fn<(value: number) => void>()};
    const lockWaitSeconds = {observe: vi.fn<(value: number) => void>()};
    const lock = new KeyedLock({lockKeys, lockQueueDepth, lockWaitSeconds});
    const d1 = deferred<void>();

    const p1 = lock.run("a", () => d1.promise);
    const p2 = lock.run("a", async () => {});
    const p3 = lock.run("a", async () => {});
    const p4 = lock.run("b", async () => {});

    expect(lockQueueDepth.observe.mock.calls).toEqual([[0], [1], [2], [0]]);
    // Set only when the key count changes
    expect(lockKeys.set.mock.calls).toEqual([[1], [2]]);

    await p4;
    expect(lockKeys.set).toHaveBeenLastCalledWith(1);
    // p1 and p4 did not wait, p2 and p3 are still queued
    expect(lockWaitSeconds.observe).toHaveBeenCalledTimes(2);

    await new Promise((resolve) => setTimeout(resolve, 20));
    d1.resolve();
    await Promise.all([p1, p2, p3]);

    expect(lockKeys.set).toHaveBeenLastCalledWith(0);
    const waits = lockWaitSeconds.observe.mock.calls.map(([value]) => value);
    expect(waits).toHaveLength(4);
    expect(waits[0]).toBeLessThan(0.015);
    expect(waits[1]).toBeLessThan(0.015);
    expect(waits[2]).toBeGreaterThanOrEqual(0.015);
    expect(waits[3]).toBeGreaterThanOrEqual(0.015);
  });
});
