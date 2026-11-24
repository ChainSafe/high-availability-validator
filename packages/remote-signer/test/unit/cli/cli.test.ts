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
    it("builds the config from lodestar-style flags", async () => {
      const config = await signerConfigFromArgs({
        ...startDefaults,
        importKeystores: [keystores],
        importKeystoresPassword: password,
        network: "hoodi",
        dataDir: path.join(dir, "data"),
      });
      expect(config.network).toEqual({
        genesisValidatorsRoot: "0x212f13fc4df078b6cb7db228f1c8307566dcecf900867401a92023d7ba99cb5f",
        genesisTime: 1742213400,
        chainConfig: "hoodi",
      });
      expect(config.store).toEqual({type: "file", dir: path.join(dir, "data")});
      expect(config.api).toEqual({});
      expect(config.keys).toHaveLength(1);
    });

    it("defaults to mainnet", async () => {
      const config = await signerConfigFromArgs({
        ...startDefaults,
        importKeystores: [keystores],
        importKeystoresPassword: password,
        dataDir: dir,
      });
      expect(config.network.chainConfig).toBe("mainnet");
    });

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

    it("refuses incomplete or mixed flags", async () => {
      const base = {...startDefaults, importKeystores: [keystores], importKeystoresPassword: password, dataDir: dir};
      await expect(signerConfigFromArgs({...startDefaults})).rejects.toThrow(
        "--bundle, --importKeystores or --keystoresDir is required"
      );
      await expect(signerConfigFromArgs({...base, dataDir: undefined})).rejects.toThrow("--dataDir is required");
      await expect(signerConfigFromArgs({...base, importKeystoresPassword: undefined})).rejects.toThrow(
        "--importKeystoresPassword is required"
      );
      await expect(signerConfigFromArgs({...base, bundle: ["b.json"]})).rejects.toThrow("--bundle cannot be combined");
      await expect(signerConfigFromArgs({...base, "api.tls.cert": "c.pem"})).rejects.toThrow("must be given together");
      await expect(signerConfigFromArgs({...base, tee: "nitro"})).rejects.toThrow("--tee nitro requires --bundle");
      const params = path.join(dir, "config.yaml");
      fs.writeFileSync(params, "SECONDS_PER_SLOT: 6\n");
      await expect(signerConfigFromArgs({...base, paramsFile: params})).rejects.toThrow(
        "--genesisValidatorsRoot and --genesisTime, is required"
      );
      const shortToken = path.join(dir, "short.txt");
      fs.writeFileSync(shortToken, "short");
      await expect(signerConfigFromArgs({...base, "api.token.admin": [shortToken]})).rejects.toThrow("at least 43");
    });

    it("reads per-key passwords in the lodestar and Teku layouts", async () => {
      const keystoreJson = fs.readFileSync(path.join(keystores, "keystore-1.json"), "utf8");
      for (const [layout, keystoreFile, secretFile] of [
        ["lodestar", `${pubkey}/voting-keystore.json`, pubkey],
        ["teku", `${pubkey}.json`, `${pubkey}.txt`],
      ]) {
        const keystoresDir = path.join(dir, layout, "keys");
        const secretsDir = path.join(dir, layout, "secrets");
        fs.mkdirSync(path.dirname(path.join(keystoresDir, keystoreFile)), {recursive: true});
        fs.mkdirSync(secretsDir, {recursive: true});
        fs.writeFileSync(path.join(keystoresDir, keystoreFile), keystoreJson);
        fs.writeFileSync(path.join(secretsDir, secretFile), "pass");
        const config = await signerConfigFromArgs({...startDefaults, keystoresDir, secretsDir, dataDir: dir});
        expect(config.keys, layout).toEqual([
          {scheme: "bls12381", keystore: JSON.parse(keystoreJson), password: "pass"},
        ]);

        fs.rmSync(path.join(secretsDir, secretFile));
        await expect(signerConfigFromArgs({...startDefaults, keystoresDir, secretsDir, dataDir: dir})).rejects.toThrow(
          "No password file"
        );
      }
      await expect(signerConfigFromArgs({...startDefaults, keystoresDir: dir, dataDir: dir})).rejects.toThrow(
        "must be given together"
      );
    });

    it("takes the genesis root and time from a genesis state file", async () => {
      const state = Buffer.alloc(64);
      state.writeBigUInt64LE(BigInt(GENESIS_TIME), 0);
      Buffer.from(GVR_HEX.slice(2), "hex").copy(state, 8);
      const genesisStateFile = path.join(dir, "genesis.ssz");
      const paramsFile = path.join(dir, "state-config.yaml");
      fs.writeFileSync(genesisStateFile, state);
      fs.writeFileSync(paramsFile, "CONFIG_NAME: devnet\n");
      const base = {...startDefaults, importKeystores: [keystores], importKeystoresPassword: password, dataDir: dir};
      const config = await signerConfigFromArgs({...base, paramsFile, genesisStateFile});
      expect(config.network.genesisValidatorsRoot).toBe(GVR_HEX);
      expect(config.network.genesisTime).toBe(GENESIS_TIME);

      fs.writeFileSync(genesisStateFile, state.subarray(0, 39));
      await expect(signerConfigFromArgs({...base, paramsFile, genesisStateFile})).rejects.toThrow("too short");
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

    it("parses the start flags the way the executable does", async () => {
      // No keystores: the handler fails after parsing, which proves every flag is known to yargs
      const argv = [
        "start",
        "--dataDir",
        dir,
        "--port",
        "0",
        "--metrics",
        "--metrics.port",
        "0",
        "--history.retention",
        "7",
      ];
      await expect(run(argv)).rejects.toThrow("--bundle, --importKeystores or --keystoresDir is required");
      await expect(run([...argv, "--dangerously-insecure", "--tee", "sgx"])).rejects.toThrow("Invalid values");
    });
  });

  describe("bundle", () => {
    // `start` erases the passphrase from the environment once the bundles are open
    beforeEach(() => vi.stubEnv(PASSPHRASE_ENV, "bundle passphrase"));

    it("refuses the memory store without --dangerously-insecure", async () => {
      const out = path.join(dir, "memory.json");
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
      ]);
      await expect(run(["start", "--bundle", out, "--port", "0", "--logLevel", "error"])).rejects.toThrow(
        "Store type memory loses slashing protection"
      );
      // and the passphrase is gone from the environment afterwards
      expect(process.env[PASSPHRASE_ENV]).toBeUndefined();
    });

    it("erases AWS credentials from the environment once the bundles are open", async () => {
      const out = path.join(dir, "memory-aws.json");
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
      ]);
      // Made up. A passphrase bundle never reaches KMS: they are only there to be erased.
      vi.stubEnv("AWS_ACCESS_KEY_ID", "ASIAFAKEFAKEFAKEFAKE");
      vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fake");
      vi.stubEnv("AWS_SESSION_TOKEN", "fake");
      await expect(run(["start", "--bundle", out, "--port", "0", "--logLevel", "error"])).rejects.toThrow(
        "Store type memory loses slashing protection"
      );
      expect(process.env.AWS_ACCESS_KEY_ID).toBeUndefined();
      expect(process.env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(process.env.AWS_SESSION_TOKEN).toBeUndefined();
    });

    it("checks the aws-kms flags of bundle create before anything else", async () => {
      const out = path.join(dir, "kms.json");
      const keyArn = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab";
      const argv = ["bundle", "create", "--out", out, "--network", "hoodi", "--store.type", "memory"];
      await expect(run([...argv, "--keyRelease.type", "aws-kms"])).rejects.toThrow(
        "needs --keyRelease.keyArn, --keyRelease.publicKey and --keyRelease.publicKeySha256"
      );
      await expect(run([...argv, "--keyRelease.type", "aws-kms", "--keyRelease.keyArn", keyArn])).rejects.toThrow(
        "needs --keyRelease.keyArn, --keyRelease.publicKey and --keyRelease.publicKeySha256"
      );
      // Not a public key: the certificate of the TLS fixture
      const kmsFlags = ["--keyRelease.type", "aws-kms", "--keyRelease.publicKeySha256", "00".repeat(32)];
      await expect(
        run([...argv, ...kmsFlags, "--keyRelease.keyArn", "alias/signer", "--keyRelease.publicKey", password])
      ).rejects.toThrow("must be a key ARN");
      await expect(
        run([...argv, ...kmsFlags, "--keyRelease.keyArn", keyArn, "--keyRelease.publicKey", password])
      ).rejects.toThrow("Public key file");
      await expect(run([...argv, "--keyRelease.keyArn", keyArn])).rejects.toThrow(
        "--keyRelease.keyArn needs --keyRelease.type aws-kms"
      );
      // The flags of the removed online wrapping are gone
      await expect(run([...argv, "--keyRelease.keyId", keyArn])).rejects.toThrow("Unknown argument");
      await expect(run([...argv, "--keyRelease.type", "gcp-kms"])).rejects.toThrow("Invalid values");
      expect(fs.existsSync(out)).toBe(false);
    });

    it("refuses to start from an aws-kms bundle without credentials in the environment", async () => {
      // Empty: the signer never looks anywhere else, so nothing here can reach AWS
      vi.stubEnv("AWS_ACCESS_KEY_ID", "");
      vi.stubEnv("AWS_SECRET_ACCESS_KEY", "");
      const out = path.join(dir, "kms-bundle.json");
      const bundle = {
        version: 1,
        keyRelease: {
          type: "aws-kms",
          keyArn: "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab",
          encryptionAlgorithm: "RSAES_OAEP_SHA_256",
        },
        encryptedDataKey: Buffer.alloc(512).toString("base64"),
        nonce: Buffer.alloc(12).toString("base64"),
        ciphertext: Buffer.alloc(32).toString("base64"),
      };
      fs.writeFileSync(out, JSON.stringify(bundle));
      await expect(signerConfigFromArgs({...startDefaults, bundle: [out]})).rejects.toThrow(
        "Bundle key release aws-kms needs AWS credentials. With --tee none: the environment variables"
      );
    });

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

    it("does not overwrite a bundle without --force", async () => {
      const out = path.join(dir, "exists.json");
      fs.writeFileSync(out, "{}", {mode: 0o644});
      const argv = ["bundle", "create", "--out", out, "--store.type", "memory"];
      await expect(run(argv)).rejects.toThrow("EEXIST");
      await run([...argv, "--force"]);
      expect(JSON.parse(fs.readFileSync(out, "utf8")).version).toBe(1);
      // An overwritten file must not keep looser permissions
      expect(fs.statSync(out).mode & 0o777).toBe(0o600);
    });

    it("puts the time sources of --clock.sources in the bundle", async () => {
      const out = path.join(dir, "clock.json");
      const sourcesFile = path.join(dir, "sources.json");
      const sources = ["a", "b", "c", "d"].map((operator) => ({operator, host: `nts.${operator}.example`}));
      fs.writeFileSync(sourcesFile, JSON.stringify(sources));
      const argv = ["bundle", "create", "--out", out, "--network", "hoodi", "--store.type", "memory"];
      await run([
        ...argv,
        "--importKeystores",
        keystores,
        "--importKeystoresPassword",
        password,
        "--clock.sources",
        sourcesFile,
      ]);
      const config = await signerConfigFromArgs({...startDefaults, bundle: [`file://${out}`]});
      expect(config.clock).toEqual({sources});

      fs.writeFileSync(sourcesFile, JSON.stringify(sources.slice(1)));
      await expect(run([...argv, "--force", "--clock.sources", sourcesFile])).rejects.toThrow("4 to 16 time sources");
      await expect(run([...argv, "--force", "--clock.sources", path.join(dir, "absent.json")])).rejects.toThrow(
        "--clock.sources is not a readable JSON file"
      );
    });

    it("refuses an empty bundle and unknown flags", async () => {
      const out = path.join(dir, "empty.json");
      await expect(run(["bundle", "create", "--out", out])).rejects.toThrow("Nothing to bundle");
      await expect(run(["bundle", "create", "--out", out, "--nope"])).rejects.toThrow("Unknown argument");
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
