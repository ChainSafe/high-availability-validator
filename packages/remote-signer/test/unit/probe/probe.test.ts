import crypto from "node:crypto";
import fs from "node:fs";
import type {AddressInfo} from "node:net";
import tls from "node:tls";
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {fetch} from "@lodestar/utils";
import {AttestOptions, Evidence} from "../../../src/platform/interface.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {createProbeServer} from "../../../src/probe/probe.js";
import {startUdpEchoServer} from "../../utils/forwarder.js";
import {makeTlsFixture, request, testLogger} from "../../utils/node.js";
import {startFakeNtpServer} from "../../utils/ntp.js";

/** Direct sockets, and an attestation that only repeats what it was given */
class TestPlatform extends NonePlatform {
  attestError: Error | null = null;

  override async attest(opts: AttestOptions): Promise<Evidence> {
    if (this.attestError !== null) throw this.attestError;
    return {format: "test", data: Buffer.concat([opts.nonce ?? Buffer.alloc(0), opts.publicKey ?? Buffer.alloc(0)])};
  }
}

describe("probe", () => {
  const platform = new TestPlatform();
  const server = createProbeServer({platform, logger: testLogger});
  let base: string;
  const closers: (() => Promise<unknown>)[] = [];

  const get = async (path: string): Promise<{status: number; body: Record<string, unknown>}> => {
    const response = await request(`${base}${path}`);
    return {status: response.status, body: response.json as Record<string, unknown>};
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    platform.attestError = null;
    for (const close of closers.splice(0)) await close();
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("describes the machine it runs on", async () => {
    const {status, body} = await get("/");
    expect(status).toBe(200);
    expect(body).toMatchObject({probe: true, tee: "none", node: process.version, arch: process.arch});
    expect(Math.abs((body.timeMs as number) - Date.now())).toBeLessThan(5000);
    expect(body).toHaveProperty("clocksource");
    expect(body).toHaveProperty("nsmDevice");
  });

  it("returns the attestation document for the nonce and key it was given", async () => {
    const {body} = await get("/attest?nonce=0102&publicKey=ff");
    expect(body).toMatchObject({ok: true, format: "test", bytes: 3});
    expect(Buffer.from(body.document as string, "base64")).toEqual(Buffer.from([1, 2, 0xff]));
  });

  it("reports an attestation failure instead of failing the request", async () => {
    platform.attestError = new Error("Platform has no attestation");
    expect((await get("/attest")).body).toEqual({ok: false, error: "Platform has no attestation"});
  });

  it.each([
    "/attest?nonce=xyz",
    "/attest?nonce=abc",
    `/attest?publicKey=${"00".repeat(1025)}`,
    "/tcp",
    "/tcp?host=example.com",
    "/tcp?host=example.com&port=0",
    "/udp?host=example.com&port=70000",
  ])("refuses %s", async (path) => {
    const {status, body} = await get(path);
    expect(status).toBe(400);
    expect(body.ok).toBe(false);
  });

  it("rejects unknown paths and POST outside the upload endpoint", async () => {
    expect((await get("/api/v1/eth2/publicKeys")).status).toBe(404);
    expect((await request(`${base}/attest`, {method: "POST"})).status).toBe(405);
  });

  it.each([0, 16 * 1024, 64 * 1024, 1024 * 1024, 4 * 1024 * 1024])(
    "transfers %i deterministic bytes and hashes the received upload",
    async (n) => {
      const seed = Buffer.from("a50b", "hex");
      const expected = Buffer.alloc(n);
      for (let offset = 0; offset < n; offset += 32) {
        const index = Buffer.alloc(4);
        index.writeUInt32BE(offset / 32);
        crypto
          .createHash("sha256")
          .update(Buffer.concat([seed, index]))
          .digest()
          .copy(expected, offset);
      }
      const response = await fetch(`${base}/bytes?n=${n}&seed=a50b`);
      expect(response.status).toBe(200);
      const downloaded = Buffer.from(await response.arrayBuffer());
      expect(downloaded.equals(expected)).toBe(true);
      const sha256 = crypto.createHash("sha256").update(expected).digest("hex");
      expect(response.headers.get("x-sha256")).toBe(sha256);
      const upload = await fetch(`${base}/bytes`, {method: "POST", body: expected});
      expect(await upload.json()).toEqual({ok: true, bytes: n, sha256});
    }
  );

  it.each(["n=-1&seed=aa", "n=8388609&seed=aa", "n=1.5&seed=aa", "n=1&seed=x", "n=1&seed=", "seed=aa"])(
    "bounds payload allocations for %s",
    async (query) => expect((await get(`/bytes?${query}`)).status).toBe(400)
  );

  it("reports kernel state and preserves unavailable kernel logs", async () => {
    const {body} = await get("/kernel");
    expect(body).toHaveProperty("exists");
    expect(body).toHaveProperty("meminfo");
    expect(body).toHaveProperty("kernelText");
    const log = await get("/kmsg");
    expect(log.status).toBe(200);
    expect(log.body.records).toBeInstanceOf(Array);
  });

  it("reports a TLS handshake that ends in the probe, and why verification failed", async () => {
    const fixture = makeTlsFixture();
    const tlsServer = tls.createServer({cert: fixture.cert, key: fixture.key}, (socket) => socket.end());
    await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => tlsServer.close(resolve)));
    closers.push(async () => fs.rmSync(fixture.dir, {recursive: true, force: true}));
    const port = (tlsServer.address() as AddressInfo).port;

    const {body} = await get(`/tcp?host=127.0.0.1&port=${port}`);
    // Self-signed: the handshake completes, the certificate is not trusted, and the probe says so
    expect(body).toMatchObject({
      ok: false,
      verified: false,
      verificationError: expect.stringContaining("SELF_SIGNED"),
      protocol: "TLSv1.3",
      certificate: {subject: "remote-signer-test"},
    });
    expect((await get(`/tcp?host=127.0.0.1&port=${port}&tls=0`)).body).toMatchObject({ok: true});
  });

  it("reports a destination that refuses the connection", async () => {
    const echo = await startUdpEchoServer();
    closers.push(() => echo.close());
    // A UDP port: nothing accepts TCP there
    const {body} = await get(`/tcp?host=127.0.0.1&port=${echo.port}`);
    expect(body).toMatchObject({ok: false, stage: "dial"});
  });

  it("verifies the requested IP rather than localhost on a forwarded TLS connection", async () => {
    const fixture = makeTlsFixture();
    const tlsServer = tls.createServer({cert: fixture.cert, key: fixture.key}, (socket) => socket.end());
    await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => tlsServer.close(resolve)));
    closers.push(async () => fs.rmSync(fixture.dir, {recursive: true, force: true}));
    const port = (tlsServer.address() as AddressInfo).port;
    const roots = tls.getCACertificates();
    tls.setDefaultCACertificates([...roots, fixture.cert]);
    // The transport can connect anywhere: the certificate must still identify the requested IP.
    const direct = new NonePlatform();
    const dial = vi.spyOn(platform, "dial").mockImplementation(() => direct.dial("127.0.0.1", port));
    try {
      expect((await get(`/tcp?host=127.0.0.1&port=${port}`)).body).toMatchObject({ok: true, verified: true});
      expect((await get(`/tcp?host=127.0.0.2&port=${port}`)).body).toMatchObject({
        ok: false,
        verified: false,
        verificationError: "ERR_TLS_CERT_ALTNAME_INVALID",
      });
    } finally {
      dial.mockRestore();
      tls.setDefaultCACertificates(roots);
    }
  });

  it("measures the server's clock against its own with one NTP exchange", async () => {
    const ntp = await startFakeNtpServer(90_000);
    closers.push(() => ntp.close());
    const {body} = await get(`/udp?host=127.0.0.1&port=${ntp.port}`);
    expect(body).toMatchObject({
      ok: true,
      authenticated: false,
      bytes: 48,
      isServerReply: true,
      stratum: 2,
      originMatches: true,
    });
    expect(Math.abs((body.serverMinusEnclaveMs as number) - 90_000)).toBeLessThan(1000);
  });

  it("flags a reply that does not repeat the request's timestamp", async () => {
    // An echo is a 48-byte reply in client mode whose origin field is still zero
    const echo = await startUdpEchoServer();
    closers.push(() => echo.close());
    const {body} = await get(`/udp?host=127.0.0.1&port=${echo.port}`);
    expect(body).toMatchObject({ok: true, isServerReply: false, originMatches: false});
  });
});
