import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {TimeoutError} from "../../../src/util/errors.js";
import {raceTimeout} from "../../../src/util/timers.js";
import {deferred} from "../../utils/defer.js";

describe("util / raceTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with the value when the promise settles first", async () => {
    const d = deferred<number>();
    const p = raceTimeout(d.promise, 100);
    d.resolve(7);
    await expect(p).resolves.toBe(7);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with the error when the promise rejects first", async () => {
    const d = deferred<number>();
    const p = raceTimeout(d.promise, 100);
    d.reject(new Error("boom"));
    await expect(p).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with TimeoutError when the timer fires first and ignores the late result", async () => {
    const d = deferred<number>();
    const p = raceTimeout(d.promise, 100);
    const assertion = expect(p).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    // A late rejection must not surface as unhandled
    d.reject(new Error("late"));
  });

  it("does not time out before the deadline", async () => {
    const d = deferred<number>();
    const p = raceTimeout(d.promise, 100);
    await vi.advanceTimersByTimeAsync(99);
    d.resolve(1);
    await expect(p).resolves.toBe(1);
  });
});
