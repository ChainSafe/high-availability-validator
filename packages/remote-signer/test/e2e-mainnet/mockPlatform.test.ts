import {execFileSync} from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {
  CURRENT_EPOCH,
  attestationMessage,
  makeTlsFixture,
  pubkeys,
  randaoMessage,
  request,
  verifySignature,
} from "../utils/node.js";
import {startFakeNtpServer} from "../utils/ntp.js";
import {
  FORWARDER_METRICS,
  FORWARDER_READY,
  Fixture,
  SignerProcess,
  assertBuildIsFresh,
  createFixture,
  runCli,
  startSigner,
} from "../utils/process.js";

// End to end: `start --tee mock`. The executable is the forwarder and launches the signer as a
// child process behind it, over unix sockets: the same path as on Nitro, minus the enclave.
// Requires `pnpm build`.

const ENV = {REMOTE_SIGNER_PASSPHRASE: "e2e mock passphrase"};

describe("remote-signer executable, --tee mock", () => {
  let fixture: Fixture;
  let tls: ReturnType<typeof makeTlsFixture>;
  let bundle: string;
  let signingToken: string;
  let signer: SignerProcess | undefined;

  const createBundle = async (out: string, extra: string[]): Promise<string> => {
    const created = await runCli(
      [
        "bundle",
        "create",
        "--out",
        out,
        "--paramsFile",
        fixture.paramsFile,
        "--genesisStateFile",
        fixture.genesisStateFile,
        "--importKeystores",
        fixture.keystores,
        "--importKeystoresPassword",
        fixture.password,
        ...extra,
      ],
      ENV
    );
    expect(created.code, created.output).toBe(0);
    return created.output;
  };

  const startMock = (args: string[] = [], bundleFile = bundle): Promise<SignerProcess> =>
    startSigner(["--tee", "mock", "--bundle", bundleFile, "--port", "0", ...args], {
      env: ENV,
      ready: FORWARDER_READY,
      metrics: FORWARDER_METRICS,
    });

  const mockDirs = (): string[] => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("remote-signer-mock-"));

  beforeAll(async () => {
    assertBuildIsFresh();
    fixture = await createFixture();
    tls = makeTlsFixture();
    bundle = path.join(fixture.dir, "mock-bundle.json");
    const output = await createBundle(bundle, [
      "--store.type",
      "file",
      "--store.dir",
      fixture.dataDir("mock"),
      "--api.tls.cert",
      path.join(tls.dir, "cert.pem"),
      "--api.tls.key",
      path.join(tls.dir, "key.pem"),
      "--api.generateTokens",
    ]);
    signingToken = /signing: (\S+)/.exec(output)?.[1] as string;
  });

  afterEach(async () => {
    // SIGKILL: a test that failed half way must not leave a process behind
    await signer?.stop("SIGKILL");
    signer = undefined;
  });

  afterAll(() => {
    fixture?.cleanup();
    if (tls !== undefined) fs.rmSync(tls.dir, {recursive: true, force: true});
  });

  const bearer = (): Record<string, string> => ({authorization: `Bearer ${signingToken}`});

  it("signs over TLS that ends in the signer, through the forwarder", async () => {
    signer = await startMock();
    const base = `https://127.0.0.1:${signer.port}`;
    // The signer's own log reaches the operator through the forwarder
    expect(signer.output()).toMatch(/Remote signer starting version=\S+ tee=mock/);
    expect(signer.output()).toMatch(/Remote signer ready .*tee=mock/);

    expect((await request(`${base}/upcheck`, {ca: tls.cert})).json).toEqual({status: "OK"});
    expect((await request(`${base}/api/v1/eth2/publicKeys`, {ca: tls.cert})).status).toBe(401);
    const keys = await request(`${base}/api/v1/eth2/publicKeys`, {ca: tls.cert, headers: bearer()});
    expect(keys.json.sort()).toEqual([...pubkeys].sort());

    const message = randaoMessage(CURRENT_EPOCH);
    const signed = await request(`${base}/api/v1/eth2/sign/${pubkeys[0]}`, {
      ca: tls.cert,
      body: message.body,
      headers: bearer(),
    });
    expect(signed.status, signed.text).toBe(200);
    expect(verifySignature(pubkeys[0], message, signed.json.signature)).toBe(true);

    // The forwarder carries ciphertext only: plain HTTP on the same port gets no answer
    await expect(request(`http://127.0.0.1:${signer.port}/upcheck`)).rejects.toThrow();
  });

  it("keeps slashing protection across a restart of forwarder and signer", async () => {
    signer = await startMock();
    const first = attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1, 0xa1);
    const url = (s: SignerProcess): string => `https://127.0.0.1:${s.port}/api/v1/eth2/sign/${pubkeys[1]}`;
    expect((await request(url(signer), {ca: tls.cert, body: first.body, headers: bearer()})).status).toBe(200);
    expect((await signer.stop("SIGTERM")).code).toBe(0);

    signer = await startMock();
    const conflicting = attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1, 0xa2);
    const refused = await request(url(signer), {ca: tls.cert, body: conflicting.body, headers: bearer()});
    expect(refused.status, refused.text).toBe(412);
  });

  it("forwards the metrics port", async () => {
    const metricsPort = await freePort();
    signer = await startMock(["--metrics", "--metrics.port", String(metricsPort)]);
    expect(signer.metricsPort).toBe(metricsPort);
    const metrics = await request(`http://127.0.0.1:${metricsPort}/metrics`);
    expect(metrics.text).toContain("signer_ready 1");
  });

  it("stops the signer on SIGTERM, exits 0 and leaves no sockets behind", async () => {
    const before = mockDirs();
    signer = await startMock();
    expect(mockDirs().length).toBe(before.length + 1);
    const result = await signer.stop("SIGTERM");
    expect(result.code, result.output).toBe(0);
    // The signer drained and closed its store before it exited
    expect(result.output).toContain("Remote signer stopped");
    expect(mockDirs()).toEqual(before);
  });

  it("exits 1 when the signer dies", async () => {
    signer = await startMock();
    const exited = signer.stop("SIGCONT");
    const child = execFileSync("pgrep", ["-P", String(signer.pid)])
      .toString()
      .trim()
      .split("\n")[0];
    process.kill(Number(child), "SIGKILL");
    const result = await exited;
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("Signer stopped unexpectedly");
    await expect(connect(signer.port)).rejects.toThrow("ECONNREFUSED");
  });

  it("stops the signer when the forwarder is killed, so a new pair can take the store", async () => {
    signer = await startMock();
    await signer.stop("SIGKILL");
    signer = undefined;

    // The orphaned signer notices, drains for up to 5 s and lets go of the store. Until then a
    // new signer refuses to start on it.
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        signer = await startMock();
        break;
      } catch (e) {
        expect((e as Error).message).toContain("is in use by another signer");
        if (Date.now() > deadline) throw e;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    expect((await request(`https://127.0.0.1:${signer.port}/upcheck`, {ca: tls.cert})).status).toBe(200);
  }, 40_000);

  it("exits 1 with the signer's error when a bundle cannot be opened", async () => {
    const result = await runCli(["start", "--tee", "mock", "--bundle", bundle, "--port", "0"], {
      REMOTE_SIGNER_PASSPHRASE: "wrong",
    });
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("wrong key or modified bundle");
    expect(result.output).toContain("exited with code 1 before it was ready");
  });

  it("refuses a bundle without TLS and tokens, as any TEE does", async () => {
    const plain = path.join(fixture.dir, "mock-plain.json");
    await createBundle(plain, ["--store.type", "memory"]);
    const result = await runCli(["start", "--tee", "mock", "--bundle", plain, "--port", "0"], ENV);
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("The API needs TLS and bearer tokens with --tee mock");
  });

  it("takes no plaintext-mode flags and no --dangerously-insecure", async () => {
    const plaintext = await runCli(
      ["start", "--tee", "mock", "--importKeystores", fixture.keystores, "--dataDir", fixture.dataDir("x")],
      ENV
    );
    expect(plaintext.code).toBe(1);
    expect(plaintext.output).toContain("--tee mock takes its settings from --bundle");

    const insecure = await runCli(["start", "--tee", "mock", "--bundle", bundle, "--dangerously-insecure"], ENV);
    expect(insecure.code).toBe(1);
    expect(insecure.output).toContain("--dangerously-insecure requires --tee none");

    const noBundle = await runCli(["start", "--tee", "mock"], ENV);
    expect(noBundle.code).toBe(1);
    expect(noBundle.output).toContain("--tee mock requires --bundle");

    const eif = await runCli(["start", "--tee", "mock", "--bundle", bundle, "--nitro.eif", "signer.eif"], ENV);
    expect(eif.code).toBe(1);
    expect(eif.output).toContain("--nitro.eif requires --tee nitro");
  });

  it("refuses the forwarder's flags without a forwarder, and a port that cannot exist", async () => {
    // Without --tee these would be ignored, and `--probe` would start a signer
    for (const flags of [["--probe"], ["--nitro.eif", "signer.eif"], ["--forward.allow", "example.com:443"]]) {
      const result = await runCli(["start", "--bundle", bundle, ...flags], ENV);
      expect(result.code, result.output).toBe(1);
      expect(result.output).toContain(`${flags[0]} requires --tee mock or --tee nitro`);
    }

    const port = await runCli(
      ["start", "--tee", "mock", "--bundle", bundle, "--forward.allow", "example.com:80000"],
      ENV
    );
    expect(port.code).toBe(1);
    expect(port.output).toContain(
      "--forward.allow must be host:port or host:port/udp, port 1 to 65535: example.com:80000"
    );
  });

  it("does not list the enclave entry points in the help", async () => {
    const help = await runCli(["--help"]);
    expect(help.output).toContain("remote-signer start");
    expect(help.output).not.toContain("enclave");
  });

  describe("--probe", () => {
    const startProbe = (args: string[] = []): Promise<SignerProcess> =>
      startSigner(["--tee", "mock", "--probe", "--port", "0", ...args], {ready: FORWARDER_READY});
    const get = async (path: string): Promise<{status: number; body: Record<string, unknown>}> => {
      const response = await request(`http://127.0.0.1:${signer?.port}${path}`);
      return {status: response.status, body: response.json as Record<string, unknown>};
    };

    it("answers diagnostics through the forwarder instead of signing", async () => {
      signer = await startProbe();
      expect(signer.output()).toContain("This is the probe image");

      const info = await get("/");
      expect(info.status).toBe(200);
      expect(info.body).toMatchObject({probe: true, tee: "mock", node: process.version});
      expect(typeof info.body.timeMs).toBe("number");

      const attested = await get("/attest?nonce=0a0b");
      expect(attested.body).toMatchObject({ok: true, format: "mock"});
      const document = JSON.parse(Buffer.from(attested.body.document as string, "base64").toString());
      expect(document.nonce).toBe(Buffer.from("0a0b", "hex").toString("base64"));

      // Not a signer: the signing API is not there
      expect((await get("/api/v1/eth2/publicKeys")).status).toBe(404);
      expect((await get("/upcheck")).status).toBe(404);

      const result = await signer.stop("SIGTERM");
      expect(result.code, result.output).toBe(0);
    });

    it("reaches any destination without --forward.allow", async () => {
      const tcp = net.createServer((socket) => socket.end());
      await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
      const tcpPort = (tcp.address() as net.AddressInfo).port;
      signer = await startProbe();
      expect((await get(`/tcp?host=127.0.0.1&port=${tcpPort}&tls=0`)).body).toMatchObject({ok: true});
      await new Promise((resolve) => tcp.close(resolve));
    });

    it("reaches only what --forward.allow lists, over TCP and UDP", async () => {
      const tcp = net.createServer((socket) => socket.end());
      await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
      const tcpPort = (tcp.address() as net.AddressInfo).port;
      const ntp = await startFakeNtpServer();
      signer = await startProbe(["--forward.allow", `127.0.0.1:${tcpPort}`, `127.0.0.1:${ntp.port}/udp`]);

      expect((await get(`/tcp?host=127.0.0.1&port=${tcpPort}&tls=0`)).body).toMatchObject({ok: true});
      const time = (await get(`/udp?host=127.0.0.1&port=${ntp.port}`)).body;
      expect(time).toMatchObject({
        ok: true,
        authenticated: false,
        isServerReply: true,
        stratum: 2,
        originMatches: true,
      });
      expect(Math.abs(time.serverMinusEnclaveMs as number)).toBeLessThan(2000);

      // The same destinations with the other protocol are not on the list
      expect((await get(`/tcp?host=127.0.0.1&port=${ntp.port}&tls=0`)).body).toMatchObject({
        ok: false,
        stage: "dial",
        error: expect.stringContaining("destination is not allowed"),
      });
      expect((await get(`/udp?host=127.0.0.1&port=${tcpPort}`)).body).toMatchObject({ok: false, stage: "dial"});
      await ntp.close();
      await new Promise((resolve) => tcp.close(resolve));
    });

    it("takes no bundle", async () => {
      const result = await runCli(["start", "--tee", "mock", "--probe", "--bundle", bundle]);
      expect(result.code).toBe(1);
      expect(result.output).toContain("--probe takes no --bundle");
    });
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const {port} = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function connect(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({host: "127.0.0.1", port});
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}
