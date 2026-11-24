import fs from "node:fs";
import {Duplex, PassThrough} from "node:stream";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {UnixChannel} from "../../../src/forwarder/channel.js";
import {Forwarder} from "../../../src/forwarder/forwarder.js";
import {CONFIG_PORT, LOG_PORT, PROXY_PORT, encodeFrame, readFrame, readLine} from "../../../src/forwarder/protocol.js";
import {
  FakeSigner,
  connectTcp,
  makeChannelDir,
  roundTrip,
  startEchoServer,
  startTestForwarder,
  startUdpEchoServer,
  testEnclaveLaunchConfig,
} from "../../utils/forwarder.js";

const API_PORT = 9000;

describe("Forwarder", () => {
  let dir: string;
  let forwarder: Forwarder | undefined;
  let signerSide: UnixChannel;

  beforeEach(() => {
    dir = makeChannelDir();
    signerSide = new UnixChannel(dir, "signer");
  });

  afterEach(async () => {
    await forwarder?.stop();
    forwarder = undefined;
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it("hands the launch config to the signer", async () => {
    const launch = testEnclaveLaunchConfig({bundleUris: ["a", "b"]});
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {launch});
    const stream = await signerSide.connect(CONFIG_PORT);
    expect(await readFrame(stream, 1024 * 1024, 1000)).toEqual(launch);
    // More than one reader gets it: a signer that restarts inside the enclave asks again
    expect(await readFrame(await signerSide.connect(CONFIG_PORT), 1024 * 1024, 1000)).toEqual(launch);
  });

  it("carries client connections to the signer's port and back", async () => {
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT));
    const [a, b] = await Promise.all([connectTcp(forwarder.apiPort), connectTcp(forwarder.apiPort)]);
    expect(await Promise.all([roundTrip(a, "first"), roundTrip(b, "second")])).toEqual(["first", "second"]);
    a.destroy();
    b.destroy();
  });

  it("forwards the metrics port to the signer's metrics port", async () => {
    const signer = new FakeSigner(dir, API_PORT);
    const metricsSigner = new FakeSigner(dir, 8008);
    await metricsSigner.start();
    forwarder = await startTestForwarder(dir, signer, {metrics: {enabled: true, host: "127.0.0.1", port: 0}});
    expect(forwarder.metricsPort).toBeGreaterThan(0);
    const client = await connectTcp(forwarder.metricsPort as number);
    expect(await roundTrip(client, "scrape")).toBe("scrape");
    client.destroy();
    await metricsSigner.exit(0);
  });

  it("prints what the signer logs", async () => {
    const lines: string[] = [];
    forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {
      onSignerLog: (chunk) => lines.push(chunk.toString()),
    });
    const log = await signerSide.connect(LOG_PORT);
    log.write("Remote signer ready\n");
    await expect.poll(() => lines.join("")).toBe("Remote signer ready\n");
    log.destroy();
  });

  it("opens the client port only once the signer accepts connections", async () => {
    const signer = new FakeSigner(dir, API_PORT, {listenAfterMs: 400});
    const started = Date.now();
    forwarder = await startTestForwarder(dir, signer);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    const client = await connectTcp(forwarder.apiPort);
    expect(await roundTrip(client, "ping")).toBe("ping");
    client.destroy();
  });

  it("fails and stops the signer when it never accepts connections", async () => {
    const signer = new FakeSigner(dir, API_PORT, {neverListen: true});
    await expect(startTestForwarder(dir, signer, {startTimeoutMs: 300})).rejects.toThrow("did not accept");
    expect(signer.stopped).toBe(true);
    // Nothing is left listening for a signer that is gone
    await expect(signerSide.connect(CONFIG_PORT)).rejects.toThrow();
  });

  it("gives up the launch and stops the signer when it is aborted", async () => {
    const signer = new FakeSigner(dir, API_PORT, {neverListen: true});
    const launching = new AbortController();
    const started = Date.now();
    const starting = startTestForwarder(dir, signer, {signal: launching.signal});
    setTimeout(() => launching.abort(new Error("Stopped by SIGINT during launch")), 50);
    await expect(starting).rejects.toThrow("Stopped by SIGINT during launch");
    // Not the start timeout of two minutes
    expect(Date.now() - started).toBeLessThan(2000);
    expect(signer.stopped).toBe(true);
    await expect(signerSide.connect(CONFIG_PORT)).rejects.toThrow();
  });

  it("launches nothing when it is aborted before the launch", async () => {
    const signer = new FakeSigner(dir, API_PORT);
    const launching = new AbortController();
    launching.abort(new Error("Stopped by SIGTERM during launch"));
    await expect(startTestForwarder(dir, signer, {signal: launching.signal})).rejects.toThrow("Stopped by SIGTERM");
    expect(signer.started).toBe(false);
  });

  it("fails when the signer exits before it is ready", async () => {
    const signer = new FakeSigner(dir, API_PORT, {neverListen: true});
    const starting = startTestForwarder(dir, signer);
    setTimeout(() => void signer.exit(7), 50);
    await expect(starting).rejects.toThrow("exited with code 7");
  });

  it.each(["timeout", "exit"])(
    "interrupts a pending readiness connection on %s and destroys a late result",
    async (reason) => {
      const signer = new FakeSigner(dir, API_PORT, {neverListen: true});
      const channel = new UnixChannel(dir, "forwarder");
      let resolveConnect: (stream: Duplex) => void = () => {};
      const connect = vi.spyOn(channel, "connect").mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveConnect = resolve;
          })
      );
      let late: PassThrough | undefined;
      const starting = startTestForwarder(dir, signer, {channel, startTimeoutMs: reason === "timeout" ? 30 : 5000});
      const rejected = expect(starting).rejects.toThrow(reason === "timeout" ? "did not accept" : "exited with code 7");
      try {
        await expect.poll(() => connect.mock.calls.length).toBe(1);
        if (reason === "exit") await signer.exit(7);
        await Promise.race([
          rejected,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("readiness stayed pending")), 250)),
        ]);
        expect(signer.stopped).toBe(true);
      } finally {
        late = new PassThrough();
        resolveConnect(late);
        // Also release the original implementation on a failing regression run.
        await starting.then(
          (running) => running.stop(),
          () => {}
        );
        await rejected.catch(() => {});
      }
      expect(late.destroyed).toBe(true);
    }
  );

  it("exits with the signer's code and closes its ports when the signer stops by itself", async () => {
    const signer = new FakeSigner(dir, API_PORT);
    forwarder = await startTestForwarder(dir, signer);
    const client = await connectTcp(forwarder.apiPort);
    const closed = new Promise((resolve) => client.once("close", resolve));
    await signer.exit(1);
    expect(await forwarder.exited).toBe(1);
    await closed;
    await expect(connectTcp(forwarder.apiPort)).rejects.toThrow("ECONNREFUSED");
  });

  it("stops the signer and exits cleanly on stop", async () => {
    const signer = new FakeSigner(dir, API_PORT);
    forwarder = await startTestForwarder(dir, signer);
    await forwarder.stop();
    expect(signer.stopped).toBe(true);
    expect(await forwarder.exited).toBe(0);
    await expect(connectTcp(forwarder.apiPort)).rejects.toThrow("ECONNREFUSED");
  });

  it("asks the signer to stop on its log stream, then gives it time before it is ended", async () => {
    const lines: string[] = [];
    const signer = new FakeSigner(dir, API_PORT);
    forwarder = await startTestForwarder(dir, signer, {
      onSignerLog: (chunk) => lines.push(chunk.toString()),
      stopGraceMs: 1234,
    });
    const log = await signerSide.connect(LOG_PORT);
    const received = new Promise<string>((resolve) => log.once("data", (data: Buffer) => resolve(data.toString())));
    log.write("ready\n");
    await expect.poll(() => lines.join("")).toBe("ready\n");

    const stopping = forwarder.stop();
    expect(await received).toBe("STOP\n");
    await stopping;
    expect(signer.stopGraceMs).toBe(1234);
    expect(await forwarder.exited).toBe(0);
    log.destroy();
  });

  it("fails when its client port is taken, and stops the signer", async () => {
    const echo = await startEchoServer();
    const signer = new FakeSigner(dir, API_PORT);
    await expect(startTestForwarder(dir, signer, {api: {host: "127.0.0.1", port: echo.port}})).rejects.toThrow(
      "EADDRINUSE"
    );
    expect(signer.stopped).toBe(true);
    await echo.close();
  });

  describe("outbound proxy", () => {
    it("connects to an allowed destination and copies bytes both ways", async () => {
      const echo = await startEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {
        allow: new Set([`127.0.0.1:${echo.port}`]),
      });
      const stream = await signerSide.connect(PROXY_PORT);
      stream.write(`CONNECT 127.0.0.1 ${echo.port}\n`);
      expect(await readLine(stream, 1000)).toBe("OK");
      expect(await roundTrip(stream, "tls client hello")).toBe("tls client hello");
      stream.destroy();
      await echo.close();
    });

    it("refuses a destination that is not on the allowlist without connecting to it", async () => {
      const echo = await startEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {
        allow: new Set(["127.0.0.1:1"]),
      });
      const stream = await signerSide.connect(PROXY_PORT);
      stream.write(`CONNECT 127.0.0.1 ${echo.port}\n`);
      expect(await readLine(stream, 1000)).toBe("ERR destination is not allowed");
      await echo.close();
    });

    it("connects to any destination when there is no allowlist", async () => {
      const echo = await startEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {allow: null});
      const stream = await signerSide.connect(PROXY_PORT);
      stream.write(`CONNECT 127.0.0.1 ${echo.port}\n`);
      expect(await readLine(stream, 1000)).toBe("OK");
      expect(await roundTrip(stream, "any destination")).toBe("any destination");
      stream.destroy();
      await echo.close();
    });

    it("ends a UDP association whose signer had already ended its side", async () => {
      const echo = await startUdpEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {allow: null});
      const stream = await signerSide.connect(PROXY_PORT);
      let closed = false;
      stream.on("close", () => {
        closed = true;
      });
      stream.on("error", () => {});
      stream.resume();
      // Request and end together: the end is there before the destination has been resolved
      stream.end(`UDP localhost ${echo.port}\n`);
      // Not held open until the forwarder stops
      await expect.poll(() => closed, {timeout: 2000}).toBe(true);
      await echo.close();
    });

    it("still answers a TCP request whose signer had already ended its side", async () => {
      const echo = await startEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {allow: null});
      const stream = await signerSide.connect(PROXY_PORT);
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      const ended = new Promise((resolve) => stream.once("end", resolve));
      stream.end(`CONNECT 127.0.0.1 ${echo.port}\nrequest`);
      await ended;
      expect(Buffer.concat(chunks).toString()).toBe("OK\nrequest");
      await echo.close();
    });

    it("reports a destination that refuses the connection", async () => {
      const echo = await startEchoServer();
      await echo.close();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {
        allow: new Set([`127.0.0.1:${echo.port}`]),
      });
      const stream = await signerSide.connect(PROXY_PORT);
      stream.write(`CONNECT 127.0.0.1 ${echo.port}\n`);
      expect(await readLine(stream, 1000)).toMatch(/^ERR .*ECONNREFUSED/);
    });

    it.each(["GET / HTTP/1.1", "CONNECT 127.0.0.1", "CONNECT 127.0.0.1 99999"])(
      "answers %j with an error",
      async (line) => {
        forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT));
        const stream = await signerSide.connect(PROXY_PORT);
        stream.write(`${line}\n`);
        expect(await readLine(stream, 1000)).toMatch(/^ERR /);
      }
    );

    it("does not parse what follows the CONNECT line", async () => {
      const echo = await startEchoServer();
      forwarder = await startTestForwarder(dir, new FakeSigner(dir, API_PORT), {
        allow: new Set([`127.0.0.1:${echo.port}`]),
      });
      const stream = await signerSide.connect(PROXY_PORT);
      // A frame header and a second CONNECT line are just bytes of the tunnel
      const payload = Buffer.concat([encodeFrame({a: 1}), Buffer.from("CONNECT evil 1\n")]);
      stream.write(Buffer.concat([Buffer.from(`CONNECT 127.0.0.1 ${echo.port}\n`), payload]));
      expect(await readLine(stream, 1000)).toBe("OK");
      const received = await new Promise<Buffer>((resolve) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          if (Buffer.concat(chunks).length >= payload.length) resolve(Buffer.concat(chunks));
        });
      });
      expect(received.equals(payload)).toBe(true);
      stream.destroy();
      await echo.close();
    });
  });
});
