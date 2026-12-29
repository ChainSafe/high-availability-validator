import fs from "node:fs";
import path from "node:path";
import {afterAll, afterEach, beforeAll, describe, expect, it} from "vitest";
import {exitMessage, signingRoleMessages} from "../utils/messages.js";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  attestationMessage,
  blockMessage,
  makeTlsFixture,
  pubkeys,
  randaoMessage,
  request,
  verifySignature,
} from "../utils/node.js";
import {
  BIN,
  Fixture,
  REPO_DIR,
  SignerProcess,
  assertBuildIsFresh,
  createFixture,
  plaintextArgs,
  runCli,
  startSigner,
} from "../utils/process.js";

// End to end: the built executable as a child process, driven over its HTTP API.
// Requires `pnpm build`. No validator client, beacon node or container is involved.

describe("remote-signer executable", () => {
  let fixture: Fixture;
  let signer: SignerProcess | undefined;

  beforeAll(async () => {
    assertBuildIsFresh();
    fixture = await createFixture();
  });

  afterEach(async () => {
    // SIGKILL: a test that failed half way must not leave a process behind
    await signer?.stop("SIGKILL");
    signer = undefined;
  });

  afterAll(() => fixture?.cleanup());

  const url = (s: SignerProcess, route: string): string => `http://127.0.0.1:${s.port}${route}`;
  const signUrl = (s: SignerProcess, pubkey: string): string => url(s, `/api/v1/eth2/sign/${pubkey}`);

  describe("plaintext mode", () => {
    it("starts, lists its keys and reports health", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("basic")));
      expect((await request(url(signer, "/api/v1/eth2/publicKeys"))).json.sort()).toEqual([...pubkeys].sort());
      expect((await request(url(signer, "/upcheck"))).json).toEqual({status: "OK"});
      expect((await request(url(signer, "/healthcheck"))).json).toEqual({ready: true, keyCount: 2});
      // The warnings an operator sees in this setup
      expect(signer.output()).toContain("Plaintext mode");
      expect(signer.output()).toContain("plain HTTP");
      expect(signer.output()).toContain("without a bearer token");
      // What identifies the network and the clock at a glance
      expect(signer.output()).toMatch(
        /Remote signer starting version=\S+ tee=none, network=e2e, genesisValidatorsRoot=0x42/
      );
      expect(signer.output()).toMatch(new RegExp(`slot=${CURRENT_SLOT}[,\\s]`));
    });

    it("signs every message type of the signing role with a valid signature", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("all-types")));
      const failures: string[] = [];
      for (const [type, message] of Object.entries(signingRoleMessages())) {
        const res = await request(signUrl(signer, pubkeys[0]), {body: message.body});
        if (res.status !== 200) {
          failures.push(`${type}: ${res.status} ${res.text}`);
        } else if (!verifySignature(pubkeys[0], message, res.json.signature)) {
          failures.push(`${type}: signature does not verify`);
        }
      }
      expect(failures).toEqual([]);
    });

    it("signs without a claimed signing root, and refuses a wrong one", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("roots")));
      const message = randaoMessage(CURRENT_EPOCH);
      const noRoot = await request(signUrl(signer, pubkeys[0]), {body: {...message.body, signingRoot: undefined}});
      expect(noRoot.status, noRoot.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, noRoot.json.signature)).toBe(true);

      const wrong = await request(signUrl(signer, pubkeys[0]), {
        body: {...message.body, signingRoot: `0x${"11".repeat(32)}`},
      });
      expect(wrong.status).toBe(400);
    });

    it("refuses a message for another network or another fork", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("network")));
      const message = randaoMessage(CURRENT_EPOCH);
      const forkInfo = message.body.fork_info as {fork: Record<string, string>; genesis_validators_root: string};

      const otherNetwork = {...forkInfo, genesis_validators_root: `0x${"99".repeat(32)}`};
      const a = await request(signUrl(signer, pubkeys[0]), {
        body: {...message.body, fork_info: otherNetwork, signingRoot: undefined},
      });
      expect(a.status, a.text).toBe(400);

      const otherFork = {...forkInfo, fork: {...forkInfo.fork, current_version: "0xdeadbeef"}};
      const b = await request(signUrl(signer, pubkeys[0]), {
        body: {...message.body, fork_info: otherFork, signingRoot: undefined},
      });
      expect(b.status, b.text).toBe(400);
    });

    it("refuses a voluntary exit when no tokens are configured", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("exit")));
      const res = await request(signUrl(signer, pubkeys[0]), {body: exitMessage(CURRENT_EPOCH).body});
      expect(res.status).toBe(403);
    });

    it("serves metrics that count what was signed and refused", async () => {
      signer = await startSigner([
        ...plaintextArgs(fixture, fixture.dataDir("metrics")),
        "--metrics",
        "--metrics.port",
        "0",
      ]);
      await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT).body});
      await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT, 0xcc).body});
      const metrics = await request(`http://127.0.0.1:${signer.metricsPort}/metrics`);
      expect(metrics.text).toContain('signer_sign_requests_total{type="BLOCK_V2",result="ok"} 1');
      expect(metrics.text).toContain('signer_sign_requests_total{type="BLOCK_V2",result="SIGNING_REFUSED"} 1');
      expect(metrics.text).toContain("signer_keys_loaded 2");
    });
  });

  describe("slashing protection", () => {
    it("refuses a double proposal and a double vote", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("double")));
      const sign = (body: unknown) => request(signUrl(signer as SignerProcess, pubkeys[0]), {body});

      expect((await sign(blockMessage(CURRENT_SLOT).body)).status).toBe(200);
      expect((await sign(blockMessage(CURRENT_SLOT).body)).status, "same block again").toBe(200);
      const block = await sign(blockMessage(CURRENT_SLOT, 0xcc).body);
      expect(block.status).toBe(412);
      expect(block.json.code).toBe("SIGNING_REFUSED");
      // A refusal is a missed duty: logged at the default level with the key and the reason
      expect((signer as SignerProcess).output()).toMatch(
        new RegExp(
          `warn.*Refused message type=BLOCK_V2, pubkey=${pubkeys[0]}, result=SIGNING_REFUSED, reason=Refused: double proposal`
        )
      );

      expect((await sign(attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body)).status).toBe(200);
      const vote = await sign(attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc).body);
      expect(vote.status).toBe(412);
    });

    it("refuses surround votes in both directions", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("surround")));
      const sign = (body: unknown) => request(signUrl(signer as SignerProcess, pubkeys[0]), {body});

      // Signed: 90 → 95. Surrounded by it: 91 → 94. Surrounding it: 89 → 96.
      expect((await sign(attestationMessage(CURRENT_EPOCH - 10, CURRENT_EPOCH - 5).body)).status).toBe(200);
      const surrounded = await sign(attestationMessage(CURRENT_EPOCH - 9, CURRENT_EPOCH - 6).body);
      expect(surrounded.status, surrounded.text).toBe(412);
      const surrounding = await sign(attestationMessage(CURRENT_EPOCH - 11, CURRENT_EPOCH - 4).body);
      expect(surrounding.status, surrounding.text).toBe(412);
      // A later, non-conflicting vote is fine
      expect((await sign(attestationMessage(CURRENT_EPOCH - 5, CURRENT_EPOCH - 3).body)).status).toBe(200);
    });

    it("refuses a block and an attestation for the future", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("future")));
      const block = await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT + 64).body});
      expect(block.status, block.text).toBe(412);
      expect(block.json.code).toBe("EARLY_SIGNING_ATTEMPT");
      const vote = await request(signUrl(signer, pubkeys[0]), {
        body: attestationMessage(CURRENT_EPOCH, CURRENT_EPOCH + 2).body,
      });
      expect(vote.status, vote.text).toBe(412);
    });

    it("signs exactly one of many conflicting blocks sent at once", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("race")));
      const target = signUrl(signer, pubkeys[0]);
      const responses = await Promise.all(
        Array.from({length: 20}, (_, i) => request(target, {body: blockMessage(CURRENT_SLOT, i + 1).body}))
      );
      const statuses = responses.map((r) => r.status);
      expect(
        statuses.filter((s) => s === 200),
        statuses.join(",")
      ).toHaveLength(1);
      expect(statuses.filter((s) => s === 412)).toHaveLength(19);
    });

    it("signs for many keys at once without mixing them up", async () => {
      signer = await startSigner(plaintextArgs(fixture, fixture.dataDir("parallel")));
      const message = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      const responses = await Promise.all(
        Array.from({length: 40}, (_, i) =>
          request(signUrl(signer as SignerProcess, pubkeys[i % 2]), {body: message.body}).then((res) => ({
            res,
            pubkey: pubkeys[i % 2],
          }))
        )
      );
      for (const {res, pubkey} of responses) {
        expect(res.status, res.text).toBe(200);
        expect(verifySignature(pubkey, message, res.json.signature)).toBe(true);
      }
    });

    it("still refuses after a clean restart", async () => {
      const dataDir = fixture.dataDir("restart");
      signer = await startSigner(plaintextArgs(fixture, dataDir));
      expect((await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT).body})).status).toBe(200);
      const stopped = await signer.stop("SIGTERM");
      expect(stopped.code, stopped.output).toBe(0);

      signer = await startSigner([...plaintextArgs(fixture, dataDir), "--metrics", "--metrics.port", "0"]);
      const res = await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT, 0xcc).body});
      expect(res.status).toBe(412);
      // Finding the store already initialized is not a compare-and-swap conflict
      const metrics = await request(`http://127.0.0.1:${signer.metricsPort}/metrics`);
      expect(metrics.text).toContain("signer_store_cas_conflicts_total 0");
      // The attested query reads the same records
      expect(
        (await request(signUrl(signer, pubkeys[0]), {body: attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH).body}))
          .status
      ).toBe(200);
      const attested = await request(url(signer, "/chainsafe/v1/attested"), {
        body: {epoch: String(CURRENT_EPOCH), pubkeys},
      });
      expect(attested.json.data.map((d: {attested: string}) => d.attested)).toEqual(["yes", "no"]);
    });

    it("still refuses, and still signs, after being killed", async () => {
      const dataDir = fixture.dataDir("killed");
      signer = await startSigner(plaintextArgs(fixture, dataDir));
      expect((await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT).body})).status).toBe(200);
      await signer.stop("SIGKILL");

      signer = await startSigner(plaintextArgs(fixture, dataDir));
      const conflicting = await request(signUrl(signer, pubkeys[0]), {body: blockMessage(CURRENT_SLOT, 0xcc).body});
      expect(conflicting.status).toBe(412);
      // The other key's record was never written: a leftover lock must not block it
      const other = await request(signUrl(signer, pubkeys[1]), {body: blockMessage(CURRENT_SLOT).body});
      expect(other.status, other.text).toBe(200);
    });

    it("refuses to start on a data directory of another network", async () => {
      const dataDir = fixture.dataDir("other-network");
      signer = await startSigner(plaintextArgs(fixture, dataDir));
      await signer.stop("SIGTERM");
      signer = undefined;

      const args = plaintextArgs(fixture, dataDir).filter(
        (a) => a !== "--genesisStateFile" && a !== fixture.genesisStateFile
      );
      const result = await runCli([
        "start",
        ...args,
        "--genesisValidatorsRoot",
        `0x${"77".repeat(32)}`,
        "--genesisTime",
        "1700000000",
      ]);
      expect(result.code).toBe(1);
      expect(result.output).toContain("different genesisValidatorsRoot");
    });
  });

  describe("process lifecycle", () => {
    it("exits 0 on SIGTERM and on SIGINT", async () => {
      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        signer = await startSigner(plaintextArgs(fixture, fixture.dataDir(`signal-${signal}`)));
        const result = await signer.stop(signal);
        expect(result.code, result.output).toBe(0);
        expect(result.output).toContain("Remote signer stopped");
        signer = undefined;
      }
    });

    it("shuts down cleanly when the signal arrives during boot or the instant it is ready", async () => {
      const {spawn} = await import("node:child_process");
      // Found under load: a SIGTERM between the "ready" log line and the handler registration
      // killed the process outright, leaving the data directory claimed.
      for (const delayMs of [0, 40, 80, 120, 160, 200, 250, 300, 400]) {
        const dataDir = fixture.dataDir(`early-signal-${delayMs}`);
        const child = spawn(process.execPath, [BIN, "start", ...plaintextArgs(fixture, dataDir)], {
          env: {...process.env, NO_COLOR: "1"},
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (d: Buffer) => (output += d.toString()));
        child.stderr.on("data", (d: Buffer) => (output += d.toString()));
        const exit = new Promise<{code: number | null; signal: string | null}>((resolve) =>
          child.on("close", (code, signal) => resolve({code, signal}))
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        child.kill("SIGTERM");
        const result = await exit;
        // Before Node has installed the handler (the first few tens of milliseconds, while modules
        // load) the default action applies and nothing has been created yet: that is fine.
        // Once the signer has claimed its directory it must exit 0 and release it.
        const claimed = output.includes("Remote signer starting");
        if (claimed) {
          expect(result, `delay ${delayMs} ms:\n${output}`).toEqual({code: 0, signal: null});
          expect(output).toContain("Remote signer stopped");
        }
        expect(fs.existsSync(path.join(dataDir, "slashing", "owner.lock")), `delay ${delayMs} ms`).toBe(false);
      }
    }, 30_000);

    it.each([
      [
        "no key source",
        (f: Fixture) => ["--dataDir", f.dataDir("x")],
        "--bundle, --importKeystores, --keystoresDir or --pq.keystoresDir is required",
      ],
      [
        "an unsecured API on a public address",
        (f: Fixture) => [...plaintextArgs(f, f.dataDir("exposed")), "--host", "0.0.0.0"],
        "pass --dangerously-insecure",
      ],
      ["an unknown flag", (f: Fixture) => [...plaintextArgs(f, f.dataDir("flag")), "--nope"], "Unknown argument"],
      [
        "a wrong keystore password",
        (f: Fixture) => {
          const wrong = path.join(f.dir, "wrong-password.txt");
          fs.writeFileSync(wrong, "nope");
          return plaintextArgs(f, f.dataDir("password")).map((a) => (a === f.password ? wrong : a));
        },
        "keystore decryption failed",
      ],
    ])("exits 1 with a one-line reason for %s", async (_name, args, message) => {
      const result = await runCli(["start", ...args(fixture)]);
      expect(result.code, result.output).toBe(1);
      expect(result.output).toContain(message);
      // No stack trace for the operator
      expect(result.output).not.toMatch(/\n\s+at .+\(.+:\d+:\d+\)/);
    });

    it("never prints a secret key, a keystore password or a token", async () => {
      signer = await startSigner([...plaintextArgs(fixture, fixture.dataDir("secrets")), "--logLevel", "debug"]);
      await request(signUrl(signer, pubkeys[0]), {body: randaoMessage(CURRENT_EPOCH).body});
      const output = signer.output();
      expect(output).not.toContain("e2e-password");
      expect(output).toContain("Signed message");
      // Secret key bytes of the fixture keys (`fromKeygen` of 0x01… and 0x02…) never appear as hex
      for (const keystore of fs.readdirSync(fixture.keystores)) {
        const {crypto} = JSON.parse(fs.readFileSync(path.join(fixture.keystores, keystore), "utf8"));
        expect(output).not.toContain(crypto.cipher.message);
      }
    });
  });

  describe("encrypted bundle with TLS and tokens", () => {
    it("creates a bundle with the CLI and serves it on a public address", async () => {
      const tls = makeTlsFixture();
      try {
        const bundle = path.join(fixture.dir, "bundle.json");
        const env = {REMOTE_SIGNER_PASSPHRASE: "e2e bundle passphrase"};
        const created = await runCli(
          [
            "bundle",
            "create",
            "--out",
            bundle,
            "--paramsFile",
            fixture.paramsFile,
            "--genesisStateFile",
            fixture.genesisStateFile,
            "--store.type",
            "file",
            "--store.dir",
            fixture.dataDir("bundle"),
            "--importKeystores",
            fixture.keystores,
            "--importKeystoresPassword",
            fixture.password,
            "--api.tls.cert",
            path.join(tls.dir, "cert.pem"),
            "--api.tls.key",
            path.join(tls.dir, "key.pem"),
            "--api.generateTokens",
          ],
          env
        );
        expect(created.code, created.output).toBe(0);
        const signingToken = /signing: (\S+)/.exec(created.output)?.[1] as string;
        const adminToken = /admin: +(\S+)/.exec(created.output)?.[1] as string;
        expect(signingToken).toHaveLength(43);

        const inspected = await runCli(["bundle", "inspect", bundle]);
        expect(JSON.parse(inspected.output).keyRelease.type).toBe("passphrase");

        // Without the passphrase the signer cannot start
        const locked = await runCli(["start", "--bundle", bundle, "--port", "0"], {REMOTE_SIGNER_PASSPHRASE: "wrong"});
        expect(locked.code).toBe(1);
        expect(locked.output).toContain("wrong key or modified bundle");

        // TLS and tokens are set: a public bind needs no --dangerously-insecure
        signer = await startSigner(["--bundle", bundle, "--host", "0.0.0.0", "--port", "0"], {env});
        expect(signer.output()).not.toContain("warn");
        const base = `https://127.0.0.1:${signer.port}`;
        const bearer = (token: string) => ({authorization: `Bearer ${token}`});

        expect((await request(`${base}/api/v1/eth2/publicKeys`, {ca: tls.cert})).status).toBe(401);
        const keys = await request(`${base}/api/v1/eth2/publicKeys`, {ca: tls.cert, headers: bearer(signingToken)});
        expect(keys.json.sort()).toEqual([...pubkeys].sort());

        const message = randaoMessage(CURRENT_EPOCH);
        const signed = await request(`${base}/api/v1/eth2/sign/${pubkeys[0]}`, {
          ca: tls.cert,
          body: message.body,
          headers: bearer(signingToken),
        });
        expect(verifySignature(pubkeys[0], message, signed.json.signature)).toBe(true);

        const exit = exitMessage(CURRENT_EPOCH);
        const refused = await request(`${base}/api/v1/eth2/sign/${pubkeys[0]}`, {
          ca: tls.cert,
          body: exit.body,
          headers: bearer(signingToken),
        });
        expect(refused.status).toBe(403);
        const exited = await request(`${base}/api/v1/eth2/sign/${pubkeys[0]}`, {
          ca: tls.cert,
          body: exit.body,
          headers: bearer(adminToken),
        });
        expect(exited.status, exited.text).toBe(200);
        expect(verifySignature(pubkeys[0], exit, exited.json.signature)).toBe(true);

        await expect(request(`http://127.0.0.1:${signer.port}/upcheck`)).rejects.toThrow();
      } finally {
        fs.rmSync(tls.dir, {recursive: true, force: true});
      }
    });
  });

  describe("kurtosis entry point", () => {
    it("starts the signer from the Web3Signer command line ethereum-package passes", async () => {
      // Arguments as in ethereum-package src/remote_signer/remote_signer_launcher.star (commit d3014d6),
      // with the mount points replaced by the fixture's directories and free ports.
      // Match the six-second devnet, booting before genesis rather than signing historic duties.
      const networkDir = path.join(fixture.dir, "kurtosis-network");
      fs.mkdirSync(networkDir);
      const paramsFile = path.join(networkDir, "config.yaml");
      fs.writeFileSync(paramsFile, `${fs.readFileSync(fixture.paramsFile, "utf8")}SLOT_DURATION_MS: "6000"\n`);
      const genesisTime = Math.ceil(Date.now() / 1000) + 15;
      const genesisState = fs.readFileSync(fixture.genesisStateFile);
      genesisState.writeBigUInt64LE(BigInt(genesisTime), 0);
      fs.writeFileSync(path.join(networkDir, "genesis.ssz"), genesisState);
      signer = await startSigner(
        [
          path.join(REPO_DIR, "kurtosis/entrypoint.sh"),
          "--http-listen-port=0",
          "--http-host-allowlist=*",
          "--metrics-enabled=true",
          "--metrics-host-allowlist=*",
          "--metrics-host=0.0.0.0",
          "--metrics-port=0",
          "eth2",
          `--network=${paramsFile}`,
          `--keystores-path=${fixture.tekuKeys}`,
          `--keystores-passwords-path=${fixture.tekuSecrets}`,
          "--slashing-protection-enabled=false",
        ],
        {
          command: "/bin/sh",
          env: {
            REMOTE_SIGNER_BIN: path.join(REPO_DIR, "packages/remote-signer/bin/remote-signer.js"),
            REMOTE_SIGNER_DATA_DIR: fixture.dataDir("kurtosis"),
          },
        }
      );
      expect((await request(url(signer, "/api/v1/eth2/publicKeys"))).json.sort()).toEqual([...pubkeys].sort());
      expect(signer.metricsPort).not.toBeNull();

      expect(signer.output()).toMatch(/Slashing protection boot floor bootSlot=-\d+, bootEpoch=-1/);
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, genesisTime * 1000 - Date.now())));
      const block = await request(signUrl(signer, pubkeys[1]), {body: blockMessage(0).body});
      expect(block.status, block.text).toBe(200);
      expect(verifySignature(pubkeys[1], blockMessage(0), block.json.signature)).toBe(true);
      const message = attestationMessage(0, 0);
      const res = await request(signUrl(signer, pubkeys[1]), {body: message.body});
      expect(res.status, res.text).toBe(200);
      expect(verifySignature(pubkeys[1], message, res.json.signature)).toBe(true);
      // Unlike the Web3Signer it replaces, slashing protection stays on
      expect(
        (
          await request(signUrl(signer, pubkeys[1]), {
            body: attestationMessage(0, 0, 0xcc).body,
          })
        ).status
      ).toBe(412);
    }, 30_000);
  });
});
