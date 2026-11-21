import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  attestationMessage,
  blockMessage,
  pubkeys,
  randaoMessage,
  request,
} from "../utils/node.js";
import {
  Fixture,
  SignerProcess,
  assertBuildIsFresh,
  createFixture,
  plaintextArgs,
  startSigner,
} from "../utils/process.js";

// Attempts to break a running signer: hostile clients, a damaged store, shutdown under load.
// The rule under test everywhere: a failure may cost a signature, never produce a second one.

describe("remote-signer hardening", () => {
  let fixture: Fixture;
  let signer: SignerProcess | undefined;
  const sockets: net.Socket[] = [];

  beforeAll(async () => {
    assertBuildIsFresh();
    fixture = await createFixture();
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await signer?.stop("SIGKILL");
    signer = undefined;
  });

  afterAll(() => fixture?.cleanup());

  const signUrl = (s: SignerProcess, pubkey: string): string => `http://127.0.0.1:${s.port}/api/v1/eth2/sign/${pubkey}`;
  const sign = (s: SignerProcess, pubkey: string, body: unknown) => request(signUrl(s, pubkey), {body});
  const start = (name: string, extra: string[] = []) =>
    startSigner([...plaintextArgs(fixture, fixture.dataDir(name)), ...extra]);
  /** Path of a key's record file in the file store */
  const record = (name: string, kind: "block" | "attestation", pubkey: string): string =>
    path.join(fixture.dataDir(name), "slashing", kind, pubkey);

  /** Open a raw connection, optionally send bytes, and report when the server closes it */
  function rawClient(port: number, payload?: string): {socket: net.Socket; closed: Promise<number>; data(): string} {
    const started = Date.now();
    let received = "";
    const socket = net.connect(port, "127.0.0.1", () => {
      if (payload !== undefined) socket.write(payload);
    });
    sockets.push(socket);
    socket.on("data", (d: Buffer) => (received += d.toString()));
    socket.on("error", () => {});
    const closed = new Promise<number>((resolve) => socket.on("close", () => resolve(Date.now() - started)));
    return {socket, closed, data: () => received};
  }

  describe("hostile clients", () => {
    it("drops clients that connect and never finish a request", {timeout: 40_000}, async () => {
      signer = await start("slow");
      const silent = rawClient(signer.port);
      const partialHeaders = rawClient(signer.port, "POST /api/v1/eth2/sign/x HTTP/1.1\r\nHost: a\r\n");
      const partialBody = rawClient(
        signer.port,
        `POST /api/v1/eth2/sign/${pubkeys[0]} HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"type":`
      );
      const drip = rawClient(signer.port, "POST /x HTTP/1.1\r\n");
      const dripTimer = setInterval(() => {
        if (!drip.socket.destroyed) drip.socket.write("X-Pad: 1\r\n");
      }, 500);
      try {
        // headersTimeout is 10 s and requestTimeout 20 s, checked once a second
        expect(await silent.closed).toBeLessThan(13_000);
        expect(await partialHeaders.closed).toBeLessThan(13_000);
        expect(await drip.closed).toBeLessThan(13_000);
        expect(await partialBody.closed).toBeLessThan(23_000);
      } finally {
        clearInterval(dripTimer);
      }
      // Nothing was signed for the half-sent message, and the signer still serves
      expect(partialBody.data()).not.toContain("signature");
      expect((await sign(signer, pubkeys[0], randaoMessage(CURRENT_EPOCH).body)).status).toBe(200);
    });

    it("keeps serving with hundreds of idle connections open", async () => {
      signer = await start("idle");
      const idle = Array.from({length: 300}, () => rawClient((signer as SignerProcess).port));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const res = await sign(signer, pubkeys[0], randaoMessage(CURRENT_EPOCH).body);
      expect(res.status).toBe(200);
      expect(idle.every((c) => !c.socket.destroyed)).toBe(true);
      // Shutdown is not held up by connections that never send anything
      const stopped = await Promise.race([
        signer.stop("SIGTERM"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
      ]);
      expect(stopped?.code).toBe(0);
      signer = undefined;
    });

    it("answers garbage on the wire with 400 or a closed connection, and survives", async () => {
      signer = await start("garbage");
      for (const payload of [
        "\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03", // TLS ClientHello on a plain HTTP port
        "GET / HTTP/9.9\r\n\r\n",
        "POST /api/v1/eth2/sign/x HTTP/1.1\r\nContent-Length: -5\r\n\r\n",
        "POST /api/v1/eth2/sign/x HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\nZZZ\r\n",
        `GET /${"a".repeat(100_000)} HTTP/1.1\r\n\r\n`,
        `GET / HTTP/1.1\r\n${"X-H: 1\r\n".repeat(5000)}\r\n`,
        "\0".repeat(4096),
      ]) {
        const client = rawClient(signer.port, payload);
        expect(await client.closed).toBeLessThan(13_000);
        expect(client.data()).not.toContain(" 200 ");
        expect(client.data()).not.toContain(" 500 ");
      }
      expect((await request(`http://127.0.0.1:${signer.port}/healthcheck`)).json.ready).toBe(true);
    }, 40_000);
  });

  describe("damaged store", () => {
    it.each([
      ["garbage", Buffer.from("not a record")],
      ["an empty file", Buffer.alloc(0)],
      ["a truncated record", null],
    ])("refuses to sign for a key whose record is %s, and keeps signing for others", async (name, content) => {
      const dir = `damaged-${name.replaceAll(" ", "-")}`;
      signer = await start(dir);
      expect(
        (await sign(signer, pubkeys[0], attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1).body)).status
      ).toBe(200);
      const file = record(dir, "attestation", pubkeys[0]);
      const original = fs.readFileSync(file);
      fs.writeFileSync(file, content ?? original.subarray(0, Math.floor(original.length / 2)));

      const res = await sign(signer, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body);
      expect(res.status, res.text).toBe(500);
      expect(res.json.code).toBe("STORE_CORRUPTED");
      // The API answer carries the code only; the detail is in the log
      expect(res.text).not.toContain(file);

      expect((await sign(signer, pubkeys[1], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body)).status).toBe(
        200
      );
      expect((await sign(signer, pubkeys[0], randaoMessage(CURRENT_EPOCH).body)).status).toBe(200);

      // A restart does not make the damage go away
      await signer.stop("SIGTERM");
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir(dir)));
      const again = await sign(signer, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body);
      expect(again.status, again.text).toBe(500);
    });

    it("detects a record that was deleted or rolled back while running", async () => {
      signer = await start("rollback");
      const first = attestationMessage(CURRENT_EPOCH - 3, CURRENT_EPOCH - 2);
      expect((await sign(signer, pubkeys[0], first.body)).status).toBe(200);
      const file = record("rollback", "attestation", pubkeys[0]);
      const old = fs.readFileSync(file);
      expect(
        (await sign(signer, pubkeys[0], attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1).body)).status
      ).toBe(200);

      // Roll the record back to the older version: the vote for CURRENT_EPOCH - 1 is "forgotten"
      fs.writeFileSync(file, old);
      const conflicting = await sign(
        signer,
        pubkeys[0],
        attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH - 1, 0xcc).body
      );
      expect(conflicting.status, conflicting.text).toBe(500);
      expect(conflicting.json.code).toBe("STORE_CORRUPTED");

      // Delete it outright
      fs.rmSync(file);
      const afterDelete = await sign(signer, pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body);
      expect(afterDelete.status, afterDelete.text).toBe(500);
    });

    it("signs nothing slashable when the store cannot be written", async () => {
      signer = await start("readonly");
      expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT - 1).body)).status).toBe(200);
      const dir = path.join(fixture.dataDir("readonly"), "slashing", "block");
      fs.chmodSync(dir, 0o500);
      try {
        const res = await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT).body);
        expect(res.status, res.text).toBe(500);
        expect(res.json.code).toBe("STORE_UNAVAILABLE");
        // Messages that need no record are unaffected
        expect((await sign(signer, pubkeys[0], randaoMessage(CURRENT_EPOCH).body)).status).toBe(200);
      } finally {
        fs.chmodSync(dir, 0o700);
      }
      // Once the store is writable again the same block can be signed
      expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT).body)).status).toBe(200);
    });

    it("keeps signing when the history log cannot be written", async () => {
      signer = await start("history-readonly");
      const history = path.join(fixture.dataDir("history-readonly"), "history");
      fs.mkdirSync(history, {recursive: true});
      fs.chmodSync(history, 0o500);
      try {
        expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT).body)).status).toBe(200);
        expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT, 0xcc).body)).status).toBe(412);
        const stopped = await signer.stop("SIGTERM");
        expect(stopped.code, stopped.output).toBe(0);
        signer = undefined;
      } finally {
        fs.chmodSync(history, 0o700);
      }
    }, 20_000);
  });

  describe("one signer per data directory", () => {
    it("refuses to start a second signer on a directory that is in use", async () => {
      signer = await start("shared");
      expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT).body)).status).toBe(200);

      await expect(startSigner(plaintextArgs(fixture, fixture.dataDir("shared")))).rejects.toThrow(
        /is in use by another signer \(pid \d+ on /
      );
      // The first one is untouched
      expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT, 0xcc).body)).status).toBe(412);
      expect((await request(`http://127.0.0.1:${signer.port}/healthcheck`)).json.ready).toBe(true);
    }, 30_000);

    it("stops signing and exits 1 when its directory is taken over", async () => {
      signer = await start("taken");
      const running = signer;
      // What a second signer writes once it has decided this one is dead
      fs.writeFileSync(
        path.join(fixture.dataDir("taken"), "slashing", "owner.lock"),
        JSON.stringify({instanceId: "other", processId: "other", pid: 1, host: "elsewhere"})
      );
      const exited = await Promise.race([
        running.stop("SIGCONT"), // no-op signal: just wait for the exit
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
      ]);
      expect(exited?.code, running.output()).toBe(1);
      expect(running.output()).toContain("taken over by another signer");
      signer = undefined;
    }, 20_000);

    it.each([
      ["its own pid, as after a container restart", (pid: number) => `${pid}`],
      ["its own pid and another process id", (pid: number) => `${pid} ${"ab".repeat(16)}`],
      ["nothing: killed between creating and filling the lock", () => ""],
      ["another live process's pid", () => `${process.pid} ${"cd".repeat(16)}`],
    ])("signs through a leftover lock file holding %s", async (name, content) => {
      const dir = `leftover-${name.length}`;
      signer = await start(dir);
      expect((await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT - 1).body)).status).toBe(200);
      fs.writeFileSync(`${record(dir, "block", pubkeys[0])}.lock`, content(signer.pid));
      const res = await sign(signer, pubkeys[0], blockMessage(CURRENT_SLOT).body);
      expect(res.status, res.text).toBe(200);
    });
  });

  describe("shutdown and crashes under load", () => {
    /** Slots a key can still propose at, newest last */
    const slots = Array.from({length: 40}, (_, i) => CURRENT_SLOT - 39 + i);

    it("honours every signature it gave out before SIGTERM", async () => {
      const dir = "sigterm-load";
      signer = await start(dir);
      const running = signer;
      // In ascending slot order per key, as a proposer would; both keys at once
      const pending = pubkeys.flatMap((pubkey) =>
        slots.map((slot) =>
          sign(running, pubkey, blockMessage(slot).body).then(
            (res) => ({pubkey, slot, status: res.status}),
            () => ({pubkey, slot, status: 0})
          )
        )
      );
      await new Promise((resolve) => setTimeout(resolve, 15));
      const stopped = await running.stop("SIGTERM");
      const results = await Promise.all(pending);
      expect(stopped.code, stopped.output).toBe(0);
      // Every message got an answer or a closed connection; none failed inside the signer
      expect(results.filter((r) => r.status >= 500)).toEqual([]);

      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir(dir)));
      const signed = results.filter((r) => r.status === 200);
      expect(signed.length).toBeGreaterThan(0);
      for (const {pubkey, slot} of signed) {
        const res = await sign(signer, pubkey, blockMessage(slot, 0xcc).body);
        expect(res.status, `slot ${slot}: ${res.text}`).toBe(412);
      }
    }, 30_000);

    it("honours every signature it gave out before repeated SIGKILL, and recovers each time", async () => {
      const dir = "sigkill-load";
      const signed: {pubkey: string; epoch: number}[] = [];
      for (let round = 0; round < 6; round++) {
        signer = await start(dir);
        const running = signer;
        // A new target epoch per round and request: all are allowed, all write the record
        const epochs = Array.from({length: 12}, (_, i) => CURRENT_EPOCH - 90 + round * 12 + i);
        const pending = pubkeys.flatMap((pubkey) =>
          epochs.map((epoch) =>
            sign(running, pubkey, attestationMessage(epoch - 1, epoch).body).then(
              (res) => ({pubkey, epoch, status: res.status, text: res.text}),
              () => ({pubkey, epoch, status: 0, text: ""})
            )
          )
        );
        await new Promise((resolve) => setTimeout(resolve, 30 + round * 12));
        await running.stop("SIGKILL");
        for (const r of await Promise.all(pending)) {
          if (r.status === 200) signed.push({pubkey: r.pubkey, epoch: r.epoch});
        }
      }

      // After six kills in the middle of writes the store opens, and no leftover lock blocks a key
      signer = await start(dir);
      for (const pubkey of pubkeys) {
        const res = await sign(signer, pubkey, attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body);
        expect(res.status, res.text).toBe(200);
      }
      expect(signed.length).toBeGreaterThan(0);
      for (const {pubkey, epoch} of signed) {
        const res = await sign(signer, pubkey, attestationMessage(epoch - 1, epoch, 0xcc).body);
        expect(res.status, `epoch ${epoch}: ${res.text}`).toBe(412);
      }
    }, 60_000);
  });
});
