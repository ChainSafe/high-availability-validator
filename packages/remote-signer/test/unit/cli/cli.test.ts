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

    it("table-json prints input for aws dynamodb create-table, one table per run", async () => {
      const definition = (name: string): unknown => ({
        TableName: name,
        KeySchema: [
          {AttributeName: "pk", KeyType: "HASH"},
          {AttributeName: "sk", KeyType: "RANGE"},
        ],
        AttributeDefinitions: [
          {AttributeName: "pk", AttributeType: "S"},
          {AttributeName: "sk", AttributeType: "S"},
        ],
        BillingMode: "PAY_PER_REQUEST",
        DeletionProtectionEnabled: true,
      });
      expect(await printed(["dynamodb", "table-json", "--slashingTable", "remote-signer-slashing"])).toEqual(
        definition("remote-signer-slashing")
      );
      expect(await printed(["dynamodb", "table-json", "--historyTable", "remote-signer-history"])).toEqual(
        definition("remote-signer-history")
      );
      const one = "Exactly one of --slashingTable and --historyTable is required";
      await expect(run(["dynamodb", "table-json"])).rejects.toThrow(one);
      await expect(run(["dynamodb", "table-json", "--slashingTable", "aaa", "--historyTable", "bbb"])).rejects.toThrow(
        one
      );
      await expect(run(["dynamodb", "table-json", "--slashingTable", "a/b"])).rejects.toThrow("table name");
      // The flag of before the two tables is gone
      await expect(run(["dynamodb", "table-json", "--table", "remote-signer"])).rejects.toThrow(/Unknown argument/);
    });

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

    it("policy-json prints the access key's policy for the two tables", async () => {
      const argv = ["dynamodb", "policy-json", "--region", "eu-west-1", "--account", "111122223333"];
      const tables = ["--slashingTable", "remote-signer-slashing", "--historyTable", "remote-signer-history"];
      const policy = await printed([...argv, ...tables]);
      expect(policy.Statement).toEqual([
        {
          Sid: "SignerSlashingRecords",
          Effect: "Allow",
          Action: ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
          Resource: "arn:aws:dynamodb:eu-west-1:111122223333:table/remote-signer-slashing",
        },
        {
          Sid: "SignerHistory",
          Effect: "Allow",
          Action: ["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"],
          Resource: "arn:aws:dynamodb:eu-west-1:111122223333:table/remote-signer-history",
        },
      ]);
      // No condition is needed any more to keep the two kinds of item apart
      expect(JSON.stringify(policy)).not.toContain("Condition");

      const noPruning = await printed([...argv, ...tables, "--no-pruneHistory"]);
      expect(noPruning.Statement[1].Action).toEqual(["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query"]);

      await expect(run([...argv, "--slashingTable", "remote-signer-slashing"])).rejects.toThrow(/historyTable/);
      await expect(
        run([...argv, "--slashingTable", "remote-signer", "--historyTable", "remote-signer"])
      ).rejects.toThrow("The history table must be another table than the slashing table");
      await expect(run([...argv.slice(0, 4), "--account", "1234", ...tables])).rejects.toThrow("12 digits");
    });
  });
});
