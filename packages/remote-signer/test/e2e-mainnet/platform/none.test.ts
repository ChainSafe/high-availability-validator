import {describe, expect, it} from "vitest";
import {NonePlatform} from "../../../src/platform/none.js";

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
});
