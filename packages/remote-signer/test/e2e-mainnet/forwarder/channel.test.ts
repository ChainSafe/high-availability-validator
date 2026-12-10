import {Duplex} from "node:stream";
import {finished} from "node:stream/promises";
import {describe, expect, it} from "vitest";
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
  it("delivers what is still being written when the other side has closed", async () => {
    const a = testStream(100);
    const b = testStream();
    bridge(a.stream, b.stream);
    // `a` ends its side first; then `b` answers and ends. `b` is finished both ways and closes
    // at once, while `a` is still writing the answer.
    a.stream.push(null);
    await expect.poll(() => b.stream.writableFinished).toBe(true);
    b.stream.push("one");
    b.stream.push("two");
    b.stream.push(null);
    await expect.poll(() => b.stream.closed, {interval: 5}).toBe(true);
    expect(a.stream.writableFinished).toBe(false);

    await finished(a.stream);
    expect(a.written).toEqual(["one", "two"]);
    expect(a.stream.writableFinished).toBe(true);
    await expect.poll(() => a.stream.closed).toBe(true);
  });
});
