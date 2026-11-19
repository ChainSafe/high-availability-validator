import {PassThrough} from "node:stream";
import {describe, expect, it} from "vitest";
import {ConnectionQueue, NonePlatform} from "../../../src/platform/none.js";
import {isLoopback} from "../../../src/platform/serve.js";

describe("NonePlatform", () => {
  const platform = new NonePlatform();

  it("carries bytes between dial and listen", async () => {
    const listener = await platform.listen(0, "127.0.0.1");
    expect(listener.port).toBeGreaterThan(0);
    const accepted = listener.connections[Symbol.asyncIterator]();

    const client = await platform.dial("127.0.0.1", listener.port);
    const server = (await accepted.next()).value;
    client.write("ping");
    const received = await new Promise<string>((resolve) => server.once("data", (d: Buffer) => resolve(d.toString())));
    expect(received).toBe("ping");

    client.destroy();
    await listener.close();
    expect((await accepted.next()).done).toBe(true);
    await expect(platform.dial("127.0.0.1", listener.port)).rejects.toThrow();
  });

  it("rejects a listen on a port in use", async () => {
    const listener = await platform.listen(0, "127.0.0.1");
    await expect(platform.listen(listener.port, "127.0.0.1")).rejects.toThrow("EADDRINUSE");
    await listener.close();
  });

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
