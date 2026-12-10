import fs from "node:fs";
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {hashToken} from "../../../src/api/auth.js";
import {SignerConfig} from "../../../src/bundle/types.js";
import {DEFAULT_TIME_SOURCES} from "../../../src/node/clock.js";
import {SignerNode, assertExposureAllowed} from "../../../src/node/signerNode.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {fakeTimeSources} from "../../utils/clock.js";
import {
  CURRENT_EPOCH,
  CURRENT_SLOT,
  GENESIS_TIME,
  SLOTS_PER_EPOCH,
  TestMessage,
  attestationMessage,
  blockMessage,
  config,
  exitMessage,
  makeTlsFixture,
  pubkeys,
  randaoMessage,
  request,
  testLaunchConfig,
  testLogger,
  testSignerConfig,
  verifySignature,
} from "../../utils/node.js";

const SIGNING_TOKEN = "s".repeat(43);
const ADMIN_TOKEN = "a".repeat(43);

describe("SignerNode", () => {
  describe("plain HTTP on loopback, no tokens", () => {
    let node: SignerNode;
    let url: string;
    let metricsUrl: string;

    beforeAll(async () => {
      // Boot in the preceding epoch, then advance the trusted host clock for the request tests.
      const bootTime = vi
        .spyOn(Date, "now")
        .mockReturnValue(GENESIS_TIME * 1000 + (CURRENT_EPOCH - 1) * SLOTS_PER_EPOCH * config.SLOT_DURATION_MS);
      try {
        node = await SignerNode.init({
          launch: testLaunchConfig({metrics: {enabled: true, host: "127.0.0.1", port: 0}}),
          config: testSignerConfig(),
          logger: testLogger,
        });
        url = `http://127.0.0.1:${node.apiPort}`;
        metricsUrl = `http://127.0.0.1:${node.metricsPort}`;
      } finally {
        bootTime.mockRestore();
      }
    });

    afterAll(() => node.close());

    function sign(pubkey: string, message: TestMessage, headers?: Record<string, string>) {
      return request(`${url}/api/v1/eth2/sign/${pubkey}`, {body: message.body, headers});
    }

    it("lists the public keys", async () => {
      const res = await request(`${url}/api/v1/eth2/publicKeys`);
      expect(res.status).toBe(200);
      expect(res.json).toEqual(pubkeys);
    });

    it("answers upcheck as JSON for lodestar and as text otherwise", async () => {
      expect((await request(`${url}/upcheck`)).json).toEqual({status: "OK"});
      const text = await request(`${url}/upcheck`, {headers: {accept: "*/*"}});
      expect(text.text).toBe("OK");
      expect(text.contentType).toContain("text/plain");
    });

    it("reports health", async () => {
      const res = await request(`${url}/healthcheck`);
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ready: true, keyCount: 2});
    });

    it("signs an attestation, a block and a randao reveal with valid signatures", async () => {
      for (const message of [
        attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH),
        blockMessage(CURRENT_SLOT),
        randaoMessage(CURRENT_EPOCH),
      ]) {
        const res = await sign(pubkeys[0], message);
        expect(res.status, res.text).toBe(200);
        expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
      }
    });

    it("returns the signature as text without Accept: application/json", async () => {
      const message = randaoMessage(CURRENT_EPOCH);
      const res = await sign(pubkeys[1], message, {accept: "*/*"});
      expect(res.contentType).toContain("text/plain");
      expect(verifySignature(pubkeys[1], message, res.text)).toBe(true);
    });

    it("accepts an uppercase identifier", async () => {
      const res = await sign(`0x${pubkeys[1].slice(2).toUpperCase()}`, randaoMessage(CURRENT_EPOCH));
      expect(res.status).toBe(200);
    });

    it("re-signs the same attestation and refuses a double vote with 412", async () => {
      const same = await sign(pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH));
      expect(same.status).toBe(200);
      const doubleVote = await sign(pubkeys[0], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc));
      expect(doubleVote.status).toBe(412);
      expect(doubleVote.json.code).toBe("SIGNING_REFUSED");
    });

    it("refuses a second block at the same slot with 412", async () => {
      expect((await sign(pubkeys[0], blockMessage(CURRENT_SLOT, 0xdd))).status).toBe(412);
    });

    it("refuses a surround vote with 412", async () => {
      // Signed above: source CURRENT_EPOCH - 1, target CURRENT_EPOCH. This one surrounds it.
      // Its target is in the future, so the time bound may refuse it first; both are 412.
      const res = await sign(pubkeys[0], attestationMessage(CURRENT_EPOCH - 2, CURRENT_EPOCH + 1));
      expect(res.status).toBe(412);
    });

    it("keeps slashing protection per key", async () => {
      const res = await sign(pubkeys[1], attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH, 0xcc));
      expect(res.status).toBe(200);
    });

    it("refuses a voluntary exit without the admin role", async () => {
      const res = await sign(pubkeys[0], exitMessage(CURRENT_EPOCH));
      expect(res.status).toBe(403);
    });

    it("maps bad messages to 400 and an unknown key to 404", async () => {
      const message = randaoMessage(CURRENT_EPOCH);
      const unknownKey = `0x${"ab".repeat(48)}`;
      expect((await sign(unknownKey, message)).status).toBe(404);
      expect((await sign("0x1234", message)).status).toBe(400);
      expect((await sign(pubkeys[0], {...message, body: {...message.body, type: "NOPE"}})).status).toBe(400);
      expect((await sign(pubkeys[0], {...message, body: {...message.body, fork_info: undefined}})).status).toBe(400);
      expect((await sign(pubkeys[0], {...message, body: {...message.body, randao_reveal: {epoch: "x"}}})).status).toBe(
        400
      );
      // Signing root that does not match the message
      const wrongRoot = {...message, body: {...message.body, signingRoot: `0x${"00".repeat(32)}`}};
      expect((await sign(pubkeys[0], wrongRoot)).status).toBe(400);
      const malformed = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {rawBody: "{"});
      expect(malformed.status).toBe(400);
    });

    it("refuses numbers that are not unsigned integers with 400", async () => {
      // lodestar's `fromJson` lets these through; `Signer` or the root check must stop them
      const attestation = attestationMessage(CURRENT_EPOCH - 1, CURRENT_EPOCH);
      for (const [field, value] of [
        ["index", "-1"],
        ["index", "1.5"],
        ["slot", "x"],
      ]) {
        const body = {...attestation.body, attestation: {...(attestation.body.attestation as object), [field]: value}};
        const res = await sign(pubkeys[1], {...attestation, body});
        expect(res.status, `${field}=${value}: ${res.text}`).toBe(400);
        // Without a claimed signing root nothing but the number checks can refuse it
        const noRoot = await sign(pubkeys[1], {...attestation, body: {...body, signingRoot: undefined}});
        expect(noRoot.status, `${field}=${value}, no root: ${noRoot.text}`).toBe(400);
      }
      const randao = randaoMessage(CURRENT_EPOCH);
      for (const epoch of ["-1", "x", "1e3"]) {
        const res = await sign(pubkeys[1], {...randao, body: {...randao.body, randao_reveal: {epoch}}});
        expect(res.status, `epoch=${epoch}: ${res.text}`).toBe(400);
        const noRoot = await sign(pubkeys[1], {
          ...randao,
          body: {...randao.body, randao_reveal: {epoch}, signingRoot: undefined},
        });
        expect(noRoot.status, `epoch=${epoch}, no root: ${noRoot.text}`).toBe(400);
      }
    });

    it("refuses a body over 1 MiB with 413", async () => {
      const res = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {body: {pad: "x".repeat(1024 * 1024)}});
      expect(res.status).toBe(413);
    });

    it("answers the attested query from the store", async () => {
      const res = await request(`${url}/chainsafe/v1/attested`, {
        body: {epoch: String(CURRENT_EPOCH), pubkeys},
      });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({
        data: [
          {pubkey: pubkeys[0], attested: "yes"},
          {pubkey: pubkeys[1], attested: "yes"},
        ],
      });
      const earlier = await request(`${url}/chainsafe/v1/attested`, {
        body: {epoch: String(CURRENT_EPOCH + 5), pubkeys: [pubkeys[0]]},
      });
      expect(earlier.json.data[0].attested).toBe("no");
      const bad = await request(`${url}/chainsafe/v1/attested`, {body: {epoch: 1, pubkeys}});
      expect(bad.status).toBe(400);
      const unknown = await request(`${url}/chainsafe/v1/attested`, {
        body: {epoch: "1", pubkeys: [`0x${"ab".repeat(48)}`]},
      });
      expect(unknown.status).toBe(404);
    });

    it("reports a boot-floor refusal as 412 and counts its error code", async () => {
      const res = await sign(pubkeys[0], blockMessage((CURRENT_EPOCH - 1) * SLOTS_PER_EPOCH));
      expect(res.status).toBe(412);
      expect(res.json.code).toBe("BOOT_FLOOR_REFUSED");
      expect((await request(`${metricsUrl}/metrics`)).text).toContain(
        'signer_sign_requests_total{type="BLOCK_V2",result="BOOT_FLOOR_REFUSED"} 1'
      );
    });

    it("serves metrics on their own port", async () => {
      const res = await request(`${metricsUrl}/metrics`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('signer_sign_requests_total{type="ATTESTATION",result="ok"}');
      expect(res.text).toContain('signer_sign_requests_total{type="ATTESTATION",result="SIGNING_REFUSED"}');
      expect(res.text).toContain("signer_keys_loaded 2");
      expect(res.text).toContain("signer_ready 1");
      expect(res.text).toContain('signer_store_duration_seconds_count{op="put"}');
      expect((await request(`${metricsUrl}/api/v1/eth2/publicKeys`)).status).toBe(404);

      // Per route and status, whatever the outcome; unknown paths do not create label values
      await request(`${url}/no/such/route/${Date.now()}`);
      const after = (await request(`${metricsUrl}/metrics`)).text;
      expect(after).toMatch(/signer_api_requests_total\{route="\/api\/v1\/eth2\/sign\/:identifier",status="200"\} \d+/);
      expect(after).toMatch(/signer_api_requests_total\{route="\/api\/v1\/eth2\/sign\/:identifier",status="412"\} \d+/);
      expect(after).toMatch(/signer_api_requests_total\{route="\/upcheck",status="200"\} \d+/);
      expect(after).toContain('signer_api_requests_total{route="unknown",status="404"} 1');
      expect(after).toMatch(/signer_build_info\{version="\d+\.\d+\.\d+[^"]*"\} 1/);
      expect(after).toContain("process_resident_memory_bytes");
      expect(after).toContain("nodejs_eventloop_lag_seconds");
    });
  });

  describe("bearer tokens", () => {
    let node: SignerNode;
    let url: string;

    beforeAll(async () => {
      node = await SignerNode.init({
        launch: testLaunchConfig(),
        config: testSignerConfig({
          api: {auth: {signing: [hashToken(SIGNING_TOKEN)], admin: [hashToken(ADMIN_TOKEN)]}},
        }),
        logger: testLogger,
      });
      url = `http://127.0.0.1:${node.apiPort}`;
    });

    afterAll(() => node.close());

    const bearer = (token: string) => ({authorization: `Bearer ${token}`});

    it("refuses a missing or unknown token with 401, before reading the message", async () => {
      for (const headers of [undefined, bearer("x".repeat(43)), {authorization: `Basic ${SIGNING_TOKEN}`}]) {
        expect((await request(`${url}/api/v1/eth2/publicKeys`, {headers})).status).toBe(401);
        const sign = await request(`${url}/api/v1/eth2/sign/not-a-key`, {body: {type: "NOPE"}, headers});
        expect(sign.status).toBe(401);
        expect((await request(`${url}/chainsafe/v1/attested`, {body: {}, headers})).status).toBe(401);
      }
    });

    it("lets the signing role sign everything except a voluntary exit", async () => {
      const headers = bearer(SIGNING_TOKEN);
      expect((await request(`${url}/api/v1/eth2/publicKeys`, {headers})).status).toBe(200);
      const signed = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {
        body: randaoMessage(CURRENT_EPOCH).body,
        headers,
      });
      expect(signed.status).toBe(200);
      const exit = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {
        body: exitMessage(CURRENT_EPOCH).body,
        headers,
      });
      expect(exit.status).toBe(403);
    });

    it("lets the admin role sign only a voluntary exit", async () => {
      const headers = bearer(ADMIN_TOKEN);
      const message = exitMessage(CURRENT_EPOCH);
      const exit = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {body: message.body, headers});
      expect(exit.status, exit.text).toBe(200);
      expect(verifySignature(pubkeys[0], message, exit.json.signature)).toBe(true);

      const randao = await request(`${url}/api/v1/eth2/sign/${pubkeys[0]}`, {
        body: randaoMessage(CURRENT_EPOCH).body,
        headers,
      });
      expect(randao.status).toBe(403);
      expect((await request(`${url}/api/v1/eth2/publicKeys`, {headers})).status).toBe(403);
    });

    it("answers 401 from the headers alone, without waiting for or reading the body", async () => {
      const net = await import("node:net");
      const head =
        `POST /api/v1/eth2/sign/${pubkeys[0]} HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\n` +
        "Content-Length: 1000000\r\n\r\n";
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = net.connect(node.apiPort, "127.0.0.1", () => socket.write(head));
        let received = "";
        socket.on("data", (d: Buffer) => {
          received += d.toString();
          socket.destroy();
          resolve(received);
        });
        socket.on("error", reject);
        setTimeout(() => {
          socket.destroy();
          resolve(`no answer; got: ${received}`);
        }, 3000);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 401 /);
    });

    it("needs no token for upcheck and healthcheck", async () => {
      expect((await request(`${url}/upcheck`)).status).toBe(200);
      expect((await request(`${url}/healthcheck`)).status).toBe(200);
    });
  });

  describe("TLS", () => {
    let node: SignerNode;
    let tls: ReturnType<typeof makeTlsFixture>;

    beforeAll(async () => {
      tls = makeTlsFixture();
      node = await SignerNode.init({
        launch: testLaunchConfig(),
        config: testSignerConfig({api: {tls: {cert: tls.cert, key: tls.key}}}),
        logger: testLogger,
      });
    });

    afterAll(async () => {
      await node.close();
      fs.rmSync(tls.dir, {recursive: true, force: true});
    });

    it("serves HTTPS with the configured certificate", async () => {
      const res = await request(`https://127.0.0.1:${node.apiPort}/api/v1/eth2/publicKeys`, {ca: tls.cert});
      expect(res.status).toBe(200);
      expect(res.json).toEqual(pubkeys);
    });

    it("does not answer plain HTTP on the TLS port", async () => {
      await expect(request(`http://127.0.0.1:${node.apiPort}/upcheck`)).rejects.toThrow();
    });
  });

  describe("boot and shutdown", () => {
    let node: SignerNode | undefined;

    afterEach(async () => {
      await node?.close();
      node = undefined;
    });

    it("stops answering after close and closes twice without error", async () => {
      node = await SignerNode.init({launch: testLaunchConfig(), config: testSignerConfig(), logger: testLogger});
      const url = `http://127.0.0.1:${node.apiPort}/upcheck`;
      expect((await request(url)).status).toBe(200);
      await node.close();
      await node.close();
      await expect(request(url)).rejects.toThrow();
    });

    it("refuses a key configured twice", async () => {
      const config = testSignerConfig();
      config.keys.push(config.keys[0]);
      await expect(SignerNode.init({launch: testLaunchConfig(), config, logger: testLogger})).rejects.toThrow(
        "configured more than once"
      );
    });

    it("refuses an invalid secret key without echoing it", async () => {
      const config = testSignerConfig({keys: [{scheme: "bls12381", secretKey: `0x${"00".repeat(32)}`}]});
      await expect(SignerNode.init({launch: testLaunchConfig(), config, logger: testLogger})).rejects.toThrow(
        "Invalid secret key"
      );
    });

    it("refuses to create a forwarded platform by itself", async () => {
      await expect(
        SignerNode.init({
          launch: testLaunchConfig({tee: "nitro"}),
          config: testSignerConfig({api: {tls: {cert: "c", key: "k"}, auth: {}}}),
          logger: testLogger,
        })
      ).rejects.toThrow("--tee nitro runs behind a forwarder");
    });

    it("refuses what a real TEE cannot trust: a local file store, and starting without time", async () => {
      const api = {tls: {cert: "c", key: "k"}, auth: {}};
      const unreachable = fakeTimeSources(
        Object.fromEntries(DEFAULT_TIME_SOURCES.map((source) => [source.operator, {unreachable: true}]))
      );
      const init = (store: SignerConfig["store"]): Promise<SignerNode> =>
        SignerNode.init({
          launch: testLaunchConfig({tee: "nitro"}),
          config: testSignerConfig({api, store}),
          logger: testLogger,
          // What a TEE's platform says of itself
          platform: Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false}),
          clock: {createTimeSource: unreachable.create, startRetryMs: 1},
        });
      await expect(init({type: "file", dir: "/tmp/never-created"})).rejects.toThrow(
        "Store type file is not available with --tee nitro"
      );
      // Never the host clock: no quorum, no signer
      await expect(init({type: "memory"})).rejects.toThrow("No time from a quorum");
      expect(unreachable.closed).toHaveLength(DEFAULT_TIME_SOURCES.length);
    });

    it("signs in a TEE on time from a quorum of operators, and closes them at shutdown", async () => {
      const tls = makeTlsFixture();
      const sources = fakeTimeSources({[DEFAULT_TIME_SOURCES[0].operator]: {silent: true}});
      const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
      const genesisTime = Math.ceil(Date.now() / 1000) + 30;
      try {
        node = await SignerNode.init({
          launch: testLaunchConfig({tee: "nitro"}),
          config: testSignerConfig({
            network: {...testSignerConfig().network, genesisTime},
            api: {tls: {cert: tls.cert, key: tls.key}, auth: {signing: [hashToken(SIGNING_TOKEN)]}},
          }),
          logger: testLogger,
          platform: Object.assign(new NonePlatform(), {name: "nitro", hostTrusted: false}),
          clock: {createTimeSource: sources.create},
        });
        elapsed.mockReturnValue(32_000); // Enter epoch zero after a pre-genesis boot.
        const message = attestationMessage(0, 0);
        const sign = (m: TestMessage) =>
          request(`https://127.0.0.1:${node?.apiPort}/api/v1/eth2/sign/${pubkeys[0]}`, {
            body: m.body,
            ca: tls.cert,
            headers: {authorization: `Bearer ${SIGNING_TOKEN}`},
          });
        const res = await sign(message);
        expect(res.status, res.text).toBe(200);
        expect(verifySignature(pubkeys[0], message, res.json.signature)).toBe(true);
        // The quorum's time, not the host's, bounds what may be signed
        expect((await sign(attestationMessage(0, 2))).status).toBe(412);

        await node.close();
        node = undefined;
        expect(sources.closed).toHaveLength(DEFAULT_TIME_SOURCES.length);
      } finally {
        elapsed.mockRestore();
        fs.rmSync(tls.dir, {recursive: true, force: true});
      }
    });

    it("keeps slashing protection across a restart on the file store", async () => {
      const dir = fs.mkdtempSync("/tmp/remote-signer-store-");
      try {
        const config = testSignerConfig({store: {type: "file", dir}});
        const bootTime = vi.spyOn(Date, "now").mockReturnValue(GENESIS_TIME * 1000 - 3000);
        try {
          node = await SignerNode.init({launch: testLaunchConfig(), config, logger: testLogger});
        } finally {
          bootTime.mockRestore();
        }
        const first = await request(`http://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkeys[0]}`, {
          body: blockMessage(CURRENT_SLOT).body,
        });
        expect(first.status, first.text).toBe(200);
        await node.close();

        node = await SignerNode.init({launch: testLaunchConfig(), config, logger: testLogger});
        const second = await request(`http://127.0.0.1:${node.apiPort}/api/v1/eth2/sign/${pubkeys[0]}`, {
          body: blockMessage(CURRENT_SLOT, 0xee).body,
        });
        expect(second.status).toBe(412);
        expect(second.json.code).toBe("BOOT_FLOOR_REFUSED");

        // A store of one network refuses a signer of another
        await node.close();
        node = undefined;
        const other = testSignerConfig({store: {type: "file", dir}});
        other.network.genesisValidatorsRoot = `0x${"43".repeat(32)}`;
        await expect(SignerNode.init({launch: testLaunchConfig(), config: other, logger: testLogger})).rejects.toThrow(
          "different genesisValidatorsRoot"
        );
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });
  });
});

describe("assertExposureAllowed", () => {
  const tlsAndAuth = {tls: {cert: "c", key: "k"}, auth: {signing: []}};
  const off = (host: string, extra = {}) => testLaunchConfig({api: {host, port: 9000}, ...extra});

  it("allows a loopback API without TLS or tokens", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "::1", "localhost"]) {
      expect(() => assertExposureAllowed(off(host), testSignerConfig())).not.toThrow();
    }
  });

  it("refuses a non-loopback API without TLS or without tokens", () => {
    expect(() => assertExposureAllowed(off("0.0.0.0"), testSignerConfig())).toThrow("no TLS and no bearer tokens");
    expect(() => assertExposureAllowed(off("10.0.0.1"), testSignerConfig({api: {tls: tlsAndAuth.tls}}))).toThrow(
      "no bearer tokens"
    );
    expect(() => assertExposureAllowed(off("::"), testSignerConfig({api: {auth: {}}}))).toThrow("no TLS");
  });

  it("allows it with --dangerously-insecure, and without the flag when both are set", () => {
    expect(() => assertExposureAllowed(off("0.0.0.0", {dangerouslyInsecure: true}), testSignerConfig())).not.toThrow();
    expect(() => assertExposureAllowed(off("0.0.0.0"), testSignerConfig({api: tlsAndAuth}))).not.toThrow();
  });

  it("requires TLS and tokens in a TEE, whatever the flag says", () => {
    const launch = off("127.0.0.1", {tee: "nitro", dangerouslyInsecure: true});
    expect(() => assertExposureAllowed(launch, testSignerConfig())).toThrow(
      "needs TLS and bearer tokens with --tee nitro"
    );
    expect(() => assertExposureAllowed(launch, testSignerConfig({api: tlsAndAuth}))).not.toThrow();
  });
});
