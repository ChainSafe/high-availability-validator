import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {toPubkeyHex} from "@lodestar/utils";
import {PASSPHRASE_ENV} from "../../../src/bundle/index.js";
import {getRemoteSignerCli} from "../../../src/cli/cli.js";
import {StartArgs, signerConfigFromArgs} from "../../../src/cli/cmds/start.js";
import {GENESIS_TIME, GVR_HEX} from "../../utils/node.js";

// The tests that need a TLS certificate from openssl or a running signer are in test/e2e-mainnet/cli/cli.test.ts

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
    vi.stubEnv(PASSPHRASE_ENV, "bundle passphrase");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, {recursive: true, force: true});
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
  });

  describe("dynamodb", () => {
    /** Runs a command and returns what it wrote to standard output, parsed */
    async function printed(argv: string[]): Promise<any> {
      const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        await run(argv);
        return JSON.parse(write.mock.calls.map(([chunk]) => String(chunk)).join(""));
      } finally {
        write.mockRestore();
      }
    }

    it("meta-json prints the network binding as input for aws dynamodb put-item", async () => {
      const argv = ["dynamodb", "meta-json", "--slashingTable", "remote-signer-slashing"];
      const item = await printed([...argv, "--genesisValidatorsRoot", GVR_HEX]);
      expect(item.TableName).toBe("remote-signer-slashing");
      expect(item.ConditionExpression).toBe("attribute_not_exists(pk)");
      expect(item.Item.pk).toEqual({S: "meta"});
      expect(item.Item.sk).toEqual({S: "record"});
      expect(item.Item.v).toEqual({N: "1"});
      // The record names the network, as base64 of its JSON
      expect(JSON.parse(Buffer.from(item.Item.d.B, "base64").toString())).toEqual({
        version: 1,
        genesisValidatorsRoot: GVR_HEX,
      });

      const hoodi = await printed([...argv, "--network", "hoodi"]);
      expect(hoodi.Item.d.B).not.toBe(item.Item.d.B);
      await expect(run(argv)).rejects.toThrow(
        "Exactly one of --network, --genesisValidatorsRoot and --genesisStateFile"
      );
      await expect(run([...argv, "--genesisValidatorsRoot", "0x1234"])).rejects.toThrow("32 bytes");
      // The binding belongs to the slashing table: there is no flag to put it in the other
      await expect(run(["dynamodb", "meta-json", "--historyTable", "x-history", "--network", "hoodi"])).rejects.toThrow(
        /slashingTable|Unknown argument/
      );
    });
  });
});
