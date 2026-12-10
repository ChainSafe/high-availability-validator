import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {toPubkeyHex} from "@lodestar/utils";
import {hashToken} from "../../../src/api/auth.js";
import {PASSPHRASE_ENV} from "../../../src/bundle/index.js";
import {getRemoteSignerCli} from "../../../src/cli/cli.js";
import {StartArgs, signerConfigFromArgs, start} from "../../../src/cli/cmds/start.js";
import {SignerNode} from "../../../src/node/signerNode.js";
import {GENESIS_TIME, GVR_HEX, makeTlsFixture, request, testLogger} from "../../utils/node.js";

const startDefaults = {
  tee: "none",
  host: "127.0.0.1",
  port: 0,
  metrics: false,
  "metrics.port": 0,
  "metrics.address": "127.0.0.1",
  logLevel: "error",
  history: true,
  "history.retention": 0,
  "dangerously-insecure": false,
  "nitro.cid": 16,
  "nitro.memory": 2048,
  "nitro.cpus": 2,
  "nitro.credentials": "imds",
} satisfies StartArgs;

describe("cli", () => {
  const secretKey = SecretKey.fromKeygen(new Uint8Array(32).fill(9));
  const pubkey = toPubkeyHex(secretKey.toPublicKey().toBytes());
  let dir: string;
  let keystores: string;
  let password: string;
  let tls: ReturnType<typeof makeTlsFixture>;
  let node: SignerNode | undefined;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-cli-"));
    keystores = path.join(dir, "keystores");
    password = path.join(dir, "password.txt");
    fs.mkdirSync(keystores);
    const keystore = await Keystore.create("pass", secretKey.toBytes(), secretKey.toPublicKey().toBytes(), "", null, {
      function: "pbkdf2",
      params: {dklen: 32, c: 16, prf: "hmac-sha256", salt: "00".repeat(32)},
    });
    fs.writeFileSync(path.join(keystores, "keystore-1.json"), keystore.stringify());
    fs.writeFileSync(password, "pass\n");
    tls = makeTlsFixture();
    vi.stubEnv(PASSPHRASE_ENV, "bundle passphrase");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    await node?.close();
    node = undefined;
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, {recursive: true, force: true});
    fs.rmSync(tls.dir, {recursive: true, force: true});
  });

  /** Runs the CLI as the executable does. Validation and handler errors both reject. */
  async function run(argv: string[]): Promise<unknown> {
    return getRemoteSignerCli(argv)
      .exitProcess(false)
      .fail((msg, err) => {
        throw err ?? new Error(msg);
      })
      .parseAsync();
  }

  describe("plaintext mode", () => {
    it("reads TLS and token files, storing only token hashes", async () => {
      const token = "t".repeat(43);
      const tokenFile = path.join(dir, "token.txt");
      fs.writeFileSync(tokenFile, `${token}\n`);
      const config = await signerConfigFromArgs({
        ...startDefaults,
        importKeystores: [keystores],
        importKeystoresPassword: password,
        dataDir: dir,
        "api.tls.cert": path.join(tls.dir, "cert.pem"),
        "api.tls.key": path.join(tls.dir, "key.pem"),
        "api.token.signing": [tokenFile],
      });
      expect(config.api.tls).toEqual({cert: tls.cert, key: tls.key});
      expect(config.api.auth).toEqual({signing: [hashToken(token)], admin: []});
      expect(JSON.stringify(config)).not.toContain(token);
    });

    it("starts a custom network from a params file", async () => {
      const params = path.join(dir, "devnet.yaml");
      // Quoted and bare scalars, as kurtosis writes them
      fs.writeFileSync(
        params,
        'CONFIG_NAME: devnet\nALTAIR_FORK_EPOCH: 0\nBELLATRIX_FORK_EPOCH: "0"\nSLOT_DURATION_MS: 6000\n'
      );
      const handler = start.handler as NonNullable<typeof start.handler>;
      // --tee none: the handler runs the signer in this process
      node = (await handler({
        ...startDefaults,
        importKeystores: [keystores],
        importKeystoresPassword: password,
        dataDir: path.join(dir, "devnet-data"),
        paramsFile: params,
        genesisValidatorsRoot: GVR_HEX,
        genesisTime: GENESIS_TIME,
      })) as SignerNode;
      const res = await request(`http://127.0.0.1:${node.apiPort}/api/v1/eth2/publicKeys`);
      expect(res.json).toEqual([pubkey]);
      expect(fs.existsSync(path.join(dir, "devnet-data", "slashing"))).toBe(true);
    });
  });

  describe("bundle", () => {
    // `start` erases the passphrase from the environment once the bundles are open
    beforeEach(() => vi.stubEnv(PASSPHRASE_ENV, "bundle passphrase"));

    it("creates a bundle, inspects it, and starts a signer from it", async () => {
      const out = path.join(dir, "bundle.json");
      await run([
        "bundle",
        "create",
        "--out",
        out,
        "--network",
        "hoodi",
        "--store.type",
        "memory",
        "--importKeystores",
        keystores,
        "--importKeystoresPassword",
        password,
        "--api.generateTokens",
      ]);

      expect(fs.statSync(out).mode & 0o777).toBe(0o600);
      const text = fs.readFileSync(out, "utf8");
      expect(text).not.toContain(pubkey.slice(2));
      expect(JSON.parse(text).keyRelease.type).toBe("passphrase");

      // The tokens are printed once
      const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
      const signingToken = /signing: (\S+)/.exec(printed)?.[1] as string;
      expect(signingToken).toHaveLength(43);

      await run(["bundle", "inspect", out]);
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain('"ciphertextBytes"');

      const config = await signerConfigFromArgs({...startDefaults, bundle: [`file://${out}`]});
      expect(config.store).toEqual({type: "memory"});
      expect(config.api.auth?.signing).toEqual([hashToken(signingToken)]);

      node = await SignerNode.init({
        launch: {
          tee: "none",
          api: {host: "127.0.0.1", port: 0},
          metrics: {enabled: false, host: "127.0.0.1", port: 0},
          history: {enabled: false, retentionDays: 0},
          dangerouslyInsecure: false,
        },
        config,
        logger: testLogger,
      });
      const url = `http://127.0.0.1:${node.apiPort}/api/v1/eth2/publicKeys`;
      expect((await request(url)).status).toBe(401);
      const res = await request(url, {headers: {authorization: `Bearer ${signingToken}`}});
      expect(res.json).toEqual([pubkey]);
    });

    it("puts a dynamodb store in the bundle, with the secret read from a file", async () => {
      const out = path.join(dir, "dynamodb.json");
      const secretFile = path.join(dir, "secret-access-key.txt");
      const tokenFile = path.join(dir, "session-token.txt");
      const secret = "cli/Secret+Access/Key0123456789abcdefghi";
      fs.writeFileSync(secretFile, `${secret}\n`);
      fs.writeFileSync(tokenFile, "cli-session-token\n");
      const base = ["bundle", "create", "--out", out, "--force", "--network", "hoodi", "--store.type", "dynamodb"];
      const required = [
        "--store.region",
        "eu-west-1",
        "--store.slashingTable",
        "remote-signer-slashing",
        "--store.historyTable",
        "remote-signer-history",
        "--store.accessKeyId",
        "AKIATESTSIGNERSTORE0",
        "--store.secretAccessKeyFile",
        secretFile,
      ];
      await run([...base, ...required]);
      expect(fs.readFileSync(out, "utf8")).not.toContain(secret);
      const minimal = await signerConfigFromArgs({...startDefaults, bundle: [out]}).catch((e: Error) => e);
      // The bundle has no keys: it opens, and the merge then asks for them
      expect((minimal as Error).message).toBe("No bundle has keys");

      await run([
        ...base,
        ...required,
        "--store.endpoint",
        "https://localhost:8443/",
        "--store.ca",
        path.join(tls.dir, "cert.pem"),
        "--store.sessionTokenFile",
        tokenFile,
        "--importKeystores",
        keystores,
        "--importKeystoresPassword",
        password,
      ]);
      const config = await signerConfigFromArgs({...startDefaults, bundle: [out]});
      expect(config.store).toEqual({
        type: "dynamodb",
        region: "eu-west-1",
        slashingTable: "remote-signer-slashing",
        historyTable: "remote-signer-history",
        endpoint: "https://localhost:8443",
        ca: tls.cert,
        credentials: {accessKeyId: "AKIATESTSIGNERSTORE0", secretAccessKey: secret, sessionToken: "cli-session-token"},
      });
      // Nothing the command printed holds the secret
      const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(printed).not.toContain(secret);
      expect(printed).not.toContain("cli-session-token");

      for (const missing of [
        "--store.region",
        "--store.slashingTable",
        "--store.historyTable",
        "--store.accessKeyId",
        "--store.secretAccessKeyFile",
      ]) {
        const argv = [...required];
        argv.splice(argv.indexOf(missing), 2);
        await expect(run([...base, ...argv])).rejects.toThrow(`${missing} is required with --store.type dynamodb`);
      }
      // The same strict checks as when the signer opens the bundle
      await expect(run([...base, ...required, "--store.endpoint", "https://example.org/path"])).rejects.toThrow(
        "store.endpoint"
      );
      // Records and history never share a table
      const oneTable = [...required];
      oneTable[oneTable.indexOf("--store.historyTable") + 1] = "remote-signer-slashing";
      await expect(run([...base, ...oneTable])).rejects.toThrow(
        "store.historyTable must be another table than store.slashingTable"
      );
      // No flag takes the secret itself
      await expect(run([...base, ...required, "--store.secretAccessKey", secret])).rejects.toThrow(/Unknown argument/);
      await expect(
        run(["bundle", "create", "--out", out, "--force", "--store.type", "memory", "--store.region", "eu-west-1"])
      ).rejects.toThrow("--store.region need --store.type dynamodb");
    });

    it("fails to start from a bundle with the wrong passphrase", async () => {
      const out = path.join(dir, "bundle.json");
      vi.stubEnv(PASSPHRASE_ENV, "wrong");
      try {
        await expect(signerConfigFromArgs({...startDefaults, bundle: [out]})).rejects.toThrow(
          "wrong key or modified bundle"
        );
      } finally {
        vi.stubEnv(PASSPHRASE_ENV, "bundle passphrase");
      }
    });
  });
});
