import {Duplex} from "node:stream";
import {finished} from "node:stream/promises";
import {describe, expect, it} from "vitest";
import {bridge} from "../../../src/forwarder/channel.js";

// The test that waits on a slow writer in real time is in test/e2e-mainnet/forwarder/channel.test.ts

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
