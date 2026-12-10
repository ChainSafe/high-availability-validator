import {ChildProcess, spawn} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {Keystore} from "@chainsafe/bls-keystore";
import {CHAIN_CONFIG_JSON, GENESIS_TIME, GVR_HEX, secretKeys} from "./node.js";

// Runs the built executable as a child process: the same thing an operator or a container starts.

const PACKAGE_DIR = path.resolve(import.meta.dirname, "../..");
export const REPO_DIR = path.resolve(PACKAGE_DIR, "../..");
export const BIN = path.join(PACKAGE_DIR, "bin/remote-signer.js");
const READY = /Remote signer ready host=\S+ port=(\d+)/;
const METRICS = /Metrics server listening host=\S+ port=(\d+)/;
/** `--tee mock`: the ports clients use are the forwarder's, not the signer's */
export const FORWARDER_READY = /Forwarder ready host=\S+ port=(\d+)/;
export const FORWARDER_METRICS = /Forwarding metrics host=\S+ port=(\d+)/;
const START_TIMEOUT_MS = 30_000;
/** Changes the clock of a signer process while it boots: see the file */
const BOOT_CLOCK = pathToFileURL(path.join(PACKAGE_DIR, "test/utils/bootClock.mjs")).href;
/** Before genesis, so that the boot floor is below every duty a test signs */
const BOOT_TIME_MS = GENESIS_TIME * 1000 - 60_000;

/**
 * Environment for a signer process that must sign duties of the current slot and of past
 * epochs right after it starts. A signer refuses every duty at or below the slot it booted in,
 * so its clock reads a time before genesis until `ready()` is called: once it has booted.
 */
function bootBeforeGenesisEnv(): {env: Record<string, string>; ready: () => void} {
  const file = path.join(os.tmpdir(), `remote-signer-boot-clock-${process.pid}-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(file, "");
  const nodeOptions = [process.env.NODE_OPTIONS, `--import=${BOOT_CLOCK}`].filter(Boolean).join(" ");
  return {
    env: {
      NODE_OPTIONS: nodeOptions,
      REMOTE_SIGNER_TEST_BOOT_CLOCK_FILE: file,
      REMOTE_SIGNER_TEST_BOOT_TIME_MS: String(BOOT_TIME_MS),
    },
    ready: () => fs.rmSync(file, {force: true}),
  };
}

/** The tests run `lib/`: refuse to test a build older than the sources */
export function assertBuildIsFresh(): void {
  const newest = (dir: string): number =>
    fs
      .readdirSync(dir, {recursive: true, withFileTypes: true})
      .filter((entry) => entry.isFile())
      .reduce((max, entry) => Math.max(max, fs.statSync(path.join(entry.parentPath, entry.name)).mtimeMs), 0);
  for (const pkg of ["remote-signer", "signer", "clock"]) {
    const dir = path.join(REPO_DIR, "packages", pkg);
    if (!fs.existsSync(path.join(dir, "lib"))) throw new Error(`packages/${pkg} is not built: run pnpm build`);
    if (newest(path.join(dir, "src")) > newest(path.join(dir, "lib"))) {
      throw new Error(`packages/${pkg}/lib is older than its src: run pnpm build`);
    }
  }
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  output: string;
}

/** Run a command to completion */
export function run(command: string, args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {env: {...process.env, ...env}, stdio: ["ignore", "pipe", "pipe"]});
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({code, signal, output}));
  });
}

export function runCli(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return run(process.execPath, [BIN, ...args], env);
}

/**
 * The executable with `--tee mock` added: `test/utils/mock/cli.ts`, through a TypeScript loader.
 * The shipped executable has no mock platform.
 */
const MOCK_CLI = ["--import", "tsx", path.join(PACKAGE_DIR, "test/utils/mock/cli.ts")];

export function runMockCli(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return run(process.execPath, [...MOCK_CLI, ...args], env);
}

/** `start --tee mock ...` on the mock executable: a forwarder with the signer as its child process */
export function startMockSigner(
  args: string[],
  opts: {env?: Record<string, string>; ready?: RegExp; metrics?: RegExp} = {}
): Promise<SignerProcess> {
  // The signer is the forwarder's child process and inherits its environment
  return startSigner([...MOCK_CLI, "start", "--tee", "mock", ...args], {
    ...opts,
    command: process.execPath,
    bootBeforeGenesis: true,
  });
}

export interface SignerProcess {
  /** Bound API port, read from the "ready" log line */
  port: number;
  metricsPort: number | null;
  pid: number;
  output(): string;
  /** Send `signal` and wait for the exit */
  stop(signal?: NodeJS.Signals): Promise<RunResult>;
}

/**
 * Start a signer and wait until it logs that it is ready. `command` defaults to the executable;
 * pass a script (the kurtosis entry point) to start it through that instead.
 * Rejects with the process output if it exits or stays silent.
 *
 * `bootBeforeGenesis`: the signer's clock reads a time before genesis until it is ready, so that
 * it signs current duties at once (`bootBeforeGenesisEnv`). Default: yes for the executable, no
 * for a `command`, whose test decides when its signer boots.
 */
export function startSigner(
  args: string[],
  opts: {
    env?: Record<string, string>;
    command?: string;
    ready?: RegExp;
    metrics?: RegExp;
    bootBeforeGenesis?: boolean;
  } = {}
): Promise<SignerProcess> {
  const readyPattern = opts.ready ?? READY;
  const metricsPattern = opts.metrics ?? METRICS;
  const [command, argv] =
    opts.command === undefined ? [process.execPath, [BIN, "start", ...args]] : [opts.command, args];
  const bootClock = (opts.bootBeforeGenesis ?? opts.command === undefined) ? bootBeforeGenesisEnv() : undefined;
  const child: ChildProcess = spawn(command, argv, {
    // NO_COLOR keeps the log lines free of escape codes for the patterns above
    env: {...process.env, NO_COLOR: "1", ...bootClock?.env, ...opts.env},
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let exited: RunResult | null = null;
  const exit = new Promise<RunResult>((resolve) => {
    child.on("close", (code, signal) => {
      bootClock?.ready();
      exited = {code, signal, output};
      resolve(exited);
    });
  });

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Signer did not become ready in ${START_TIMEOUT_MS} ms:\n${output}`));
    }, START_TIMEOUT_MS);

    const onData = (d: Buffer): void => {
      output += d.toString();
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colors from the log
      const ready = readyPattern.exec(output.replace(/\u001b\[[0-9;]*m/g, "").replaceAll(",", ""));
      if (ready === null) return;
      clearTimeout(timeout);
      // Booted: from here on the signer runs on the host's clock
      bootClock?.ready();
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colors from the log
      const metrics = metricsPattern.exec(output.replace(/\u001b\[[0-9;]*m/g, "").replaceAll(",", ""));
      resolve({
        port: Number(ready[1]),
        metricsPort: metrics === null ? null : Number(metrics[1]),
        pid: child.pid as number,
        output: () => output,
        stop: (signal = "SIGTERM") => {
          if (exited === null) child.kill(signal);
          return exit;
        },
      });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", reject);
    void exit.then((result) => {
      clearTimeout(timeout);
      reject(new Error(`Signer exited with code ${result.code} before it was ready:\n${result.output}`));
    });
  });
}

export interface Fixture {
  dir: string;
  /** Chain config of the test network (every fork active from genesis) */
  paramsFile: string;
  /** First 40 bytes are what the signer reads: genesis time and genesis validators root */
  genesisStateFile: string;
  /** `--importKeystores` layout: all keystores, one password */
  keystores: string;
  password: string;
  /** Teku layout, as kurtosis' ethereum-package mounts it: `<pubkey>.json` + `<pubkey>.txt` */
  tekuKeys: string;
  tekuSecrets: string;
  /** A new, empty data directory */
  dataDir(name: string): string;
  cleanup(): void;
}

/** Files of a devnet as an operator (or kurtosis) would hand them to the signer */
export async function createFixture(): Promise<Fixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-e2e-"));
  const paramsFile = path.join(dir, "config.yaml");
  const genesisStateFile = path.join(dir, "genesis.ssz");
  const keystores = path.join(dir, "keystores");
  const password = path.join(dir, "password.txt");
  const tekuKeys = path.join(dir, "teku-keys");
  const tekuSecrets = path.join(dir, "teku-secrets");
  for (const d of [keystores, tekuKeys, tekuSecrets]) fs.mkdirSync(d);

  // Quoted values, as in a kurtosis-generated config.yaml
  const yaml = Object.entries({CONFIG_NAME: "e2e", ...CHAIN_CONFIG_JSON})
    .map(([key, value]) => `${key}: "${value}"`)
    .join("\n");
  fs.writeFileSync(paramsFile, `${yaml}\n`);

  const state = Buffer.alloc(128);
  state.writeBigUInt64LE(BigInt(GENESIS_TIME), 0);
  Buffer.from(GVR_HEX.slice(2), "hex").copy(state, 8);
  fs.writeFileSync(genesisStateFile, state);

  fs.writeFileSync(password, "e2e-password\n");
  for (const [i, secretKey] of secretKeys.entries()) {
    const pubkey = secretKey.toPublicKey().toBytes();
    const pubkeyHex = `0x${Buffer.from(pubkey).toString("hex")}`;
    // Low-cost KDF: the format is what is under test, not the work factor
    const kdf = {
      function: "pbkdf2",
      params: {dklen: 32, c: 16, prf: "hmac-sha256", salt: "00".repeat(32)},
    } as const;
    const shared = await Keystore.create("e2e-password", secretKey.toBytes(), pubkey, "", null, kdf);
    fs.writeFileSync(path.join(keystores, `keystore-${i}.json`), shared.stringify());
    const own = await Keystore.create(`secret-${i}`, secretKey.toBytes(), pubkey, "", null, kdf);
    fs.writeFileSync(path.join(tekuKeys, `${pubkeyHex}.json`), own.stringify());
    fs.writeFileSync(path.join(tekuSecrets, `${pubkeyHex}.txt`), `secret-${i}`);
  }

  return {
    dir,
    paramsFile,
    genesisStateFile,
    keystores,
    password,
    tekuKeys,
    tekuSecrets,
    dataDir: (name) => path.join(dir, "data", name),
    cleanup: () => fs.rmSync(dir, {recursive: true, force: true}),
  };
}

/** Flags of a plaintext-mode signer on the fixture's network */
export function plaintextArgs(fixture: Fixture, dataDir: string): string[] {
  return [
    "--paramsFile",
    fixture.paramsFile,
    "--genesisStateFile",
    fixture.genesisStateFile,
    "--importKeystores",
    fixture.keystores,
    "--importKeystoresPassword",
    fixture.password,
    "--dataDir",
    dataDir,
    "--port",
    "0",
  ];
}
