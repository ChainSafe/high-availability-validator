import {Duplex} from "node:stream";
import {finished} from "node:stream/promises";
import {describe, expect, it, vi} from "vitest";
import {bridge} from "../../../src/forwarder/channel.js";

/** A stream the test feeds by hand; each write takes `writeMs` to complete, as towards a slow reader */
function testStream(writeMs = 0): {stream: Duplex; written: string[]} {
  const written: string[] = [];
  const stream = new Duplex({
    allowHalfOpen: true,
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      setTimeout(() => {
        written.push(chunk.toString());
        callback();
      }, writeMs);
    },
  });
  stream.on("error", () => {});
  return {stream, written};
}

describe("bridge", () => {
  it("copies both ways and passes a half-close on", async () => {
    const a = testStream();
    const b = testStream();
    bridge(a.stream, b.stream);
    a.stream.push("request");
    a.stream.push(null);
    await expect.poll(() => b.stream.writableFinished).toBe(true);
    expect(b.written).toEqual(["request"]);
    // The other direction is still open
    expect(a.stream.destroyed).toBe(false);
    b.stream.push("reply");
    b.stream.push(null);
    await finished(a.stream);
    expect(a.written).toEqual(["reply"]);
  });

  it("delivers what is still being written when the other side has closed", async () => {
    // The writes of `testStream` are timers: on a fake clock the slow reader takes no real time.
    // The streams' own events are not timers, and have happened once the clock has been advanced.
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});
    try {
      const a = testStream(100);
      const b = testStream();
      bridge(a.stream, b.stream);
      // `a` ends its side first; then `b` answers and ends. `b` is finished both ways and closes
      // at once, while `a` is still writing the answer.
      a.stream.push(null);
      await vi.advanceTimersByTimeAsync(0);
      await expect.poll(() => b.stream.writableFinished).toBe(true);
      b.stream.push("one");
      b.stream.push("two");
      b.stream.push(null);
      await vi.advanceTimersByTimeAsync(0);
      await expect.poll(() => b.stream.closed, {interval: 5}).toBe(true);
      expect(a.stream.writableFinished).toBe(false);

      const written = finished(a.stream);
      await vi.advanceTimersByTimeAsync(200);
      await written;
      expect(a.written).toEqual(["one", "two"]);
      expect(a.stream.writableFinished).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      await expect.poll(() => a.stream.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("destroys both when one closes before it has ended both ways", async () => {
    const a = testStream();
    const b = testStream();
    bridge(a.stream, b.stream);
    a.stream.push(null);
    await expect.poll(() => b.stream.writableFinished).toBe(true);
    // `b` goes away without ending its side
    b.stream.destroy();
    await expect.poll(() => a.stream.destroyed).toBe(true);
  });

  it("destroys both on an error", async () => {
    const a = testStream();
    const b = testStream();
    bridge(a.stream, b.stream);
    a.stream.destroy(new Error("reset"));
    await expect.poll(() => b.stream.destroyed).toBe(true);
  });
});
