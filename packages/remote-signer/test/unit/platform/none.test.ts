import {PassThrough} from "node:stream";
import {describe, expect, it} from "vitest";
import {ConnectionQueue, NonePlatform} from "../../../src/platform/none.js";
import {isLoopback} from "../../../src/platform/serve.js";

// The tests that listen on and dial TCP are in test/e2e-mainnet/platform/none.test.ts

describe("NonePlatform", () => {
  const platform = new NonePlatform();

  it("has no attestation", async () => {
    await expect(platform.attest({})).rejects.toThrow("no attestation");
  });
});

describe("ConnectionQueue", () => {
  it("hands out connections in order, queued or awaited", async () => {
    const queue = new ConnectionQueue();
    const [a, b] = [new PassThrough(), new PassThrough()];
    const iterator = queue[Symbol.asyncIterator]();
    queue.push(a);
    expect((await iterator.next()).value).toBe(a);
    const pending = iterator.next();
    queue.push(b);
    expect((await pending).value).toBe(b);
  });

  it("destroys connections that arrive after or were queued at end", async () => {
    const queue = new ConnectionQueue();
    const [queued, late] = [new PassThrough(), new PassThrough()];
    queue.push(queued);
    queue.end();
    queue.push(late);
    expect(queued.destroyed).toBe(true);
    expect(late.destroyed).toBe(true);
    expect((await queue[Symbol.asyncIterator]().next()).done).toBe(true);
  });
});

describe("isLoopback", () => {
  it.each(["127.0.0.1", "127.1.2.3", "::1", "localhost"])("accepts %s", (host) => {
    expect(isLoopback(host)).toBe(true);
  });

  it.each(["0.0.0.0", "::", "10.0.0.1", "example.com", "127.0.0.1.example.com", "1127.0.0.1"])("refuses %s", (host) => {
    expect(isLoopback(host)).toBe(false);
  });
});
