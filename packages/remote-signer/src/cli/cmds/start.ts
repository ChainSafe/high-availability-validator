import {LogLevel, LogLevels} from "@lodestar/logger";
import {CliCommand, CliCommandOptions, Logger} from "@lodestar/utils";
import {AWS_CREDENTIAL_ENV} from "../../bundle/awsKms.js";
import {PASSPHRASE_ENV, awsCredentialsFromEnv, loadBundles, mergePayloads} from "../../bundle/index.js";
import {SignerConfig} from "../../bundle/types.js";
import {Forwarder} from "../../forwarder/forwarder.js";
import {createLogger} from "../../logger.js";
import {LaunchConfig, SignerNode} from "../../node/signerNode.js";
import {NonePlatform} from "../../platform/none.js";
import {PAYLOAD_ARG_NAMES, PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";
import {runNode} from "../runNode.js";
import {startForwarder} from "../startForwarder.js";
import {TEES, Tee, findTee} from "../tee.js";

export type StartArgs = PayloadArgs & {
  tee: string;
  bundle?: string[];
  host: string;
  port: number;
  metrics: boolean;
  "metrics.port": number;
  "metrics.address": string;
  logLevel: string;
  history: boolean;
  "history.retention": number;
  "dangerously-insecure": boolean;
  dataDir?: string;
  "nitro.eif"?: string;
  "nitro.cid": number;
  "nitro.memory": number;
  "nitro.cpus": number;
  probe?: boolean;
  "nitro.credentials": string;
};

const startOptions: CliCommandOptions<StartArgs> = {
  ...payloadOptions,
  tee: {
    description: "Trusted execution environment the signer runs in",
    type: "string",
    choices: ["none", ...TEES.map((tee) => tee.name)],
    default: "none",
  },
  bundle: {
    description: "URI of an encrypted bundle, repeatable. Without it the signer runs in plaintext mode",
    type: "array",
    string: true,
  },
  host: {description: "API bind address", type: "string", default: "127.0.0.1", group: "api"},
  port: {description: "API port", type: "number", default: 9000, group: "api"},
  metrics: {
    description: "Enable the Prometheus metrics HTTP server",
    type: "boolean",
    default: false,
    group: "metrics",
  },
  "metrics.port": {description: "Metrics port", type: "number", default: 8008, group: "metrics"},
  "metrics.address": {description: "Metrics bind address", type: "string", default: "127.0.0.1", group: "metrics"},
  logLevel: {description: "Logging verbosity", type: "string", choices: LogLevels, default: LogLevel.info},
  history: {description: "Write the signing history log", type: "boolean", default: true},
  "history.retention": {description: "Days to keep history. 0 = forever", type: "number", default: 0},
  "dangerously-insecure": {
    description:
      "Allow plain HTTP and an API without bearer tokens on a non-loopback address. Testing only. Requires --tee none",
    type: "boolean",
    default: false,
  },
  dataDir: {
    description: "Plaintext mode: directory of the file store (slashing protection and history)",
    type: "string",
  },
  "nitro.eif": {description: "--tee nitro: path of the enclave image file", type: "string", group: "forwarder"},
  "nitro.cid": {description: "--tee nitro: vsock CID of the enclave", type: "number", default: 16, group: "forwarder"},
  "nitro.memory": {
    description: "--tee nitro: enclave memory in MiB",
    type: "number",
    default: 2048,
    group: "forwarder",
  },
  "nitro.cpus": {description: "--tee nitro: enclave vCPUs", type: "number", default: 2, group: "forwarder"},
  probe: {
    // Not listed in --help: a diagnostic for a first enclave run, not a way to run a signer
    hidden: true,
    description: "--tee nitro: the image is the hardware probe, not a signer. Diagnostics only",
    type: "boolean",
    group: "forwarder",
  },
  "nitro.credentials": {
    description:
      "--tee nitro: where the signer's cloud API credentials come from. imds: the instance role, read by the forwarder",
    type: "string",
    choices: ["imds", "none"],
    default: "imds",
    group: "forwarder",
  },
};

/** `tees`: the platforms `--tee` accepts besides `none`. A test adds its own. */
export const createStartCommand = (
  tees: readonly Tee[] = TEES
): CliCommand<StartArgs, Record<never, never>, SignerNode | Forwarder> => ({
  command: "start",
  describe: "Run the remote signer",
  examples: [
    {
      command: "start --importKeystores ./keystores --importKeystoresPassword ./password.txt --dataDir ./data",
      description: "Plaintext mode on mainnet, API on http://127.0.0.1:9000",
    },
    {command: "start --bundle ./bundle.json", description: "Keys and settings from an encrypted bundle"},
    {
      command: "start --tee nitro --nitro.eif ./signer.eif --bundle ./bundle.json --host 0.0.0.0",
      description: "On a Nitro parent instance: launch the enclave and forward its connections",
    },
  ],
  options: {...startOptions, tee: {...startOptions.tee, choices: ["none", ...tees.map((tee) => tee.name)]}},
  handler: async (args) => {
    const logger = createLogger({level: args.logLevel as LogLevel});
    if (args.tee !== "none") return runForwarder(args, findTee(tees, args.tee), logger);

    // Flags of the forwarder: without one there is nothing they could apply to
    const forwarderArgs = (["probe", "nitro.eif"] as const).filter((name) => args[name] !== undefined);
    if (forwarderArgs.length > 0) {
      throw new Error(`${forwarderArgs.map((n) => `--${n}`).join(", ")} requires --tee nitro`);
    }

    const launch = launchConfigFromArgs(args);
    const config = await signerConfigFromArgs(args);
    // The bundles are open: nothing later needs the passphrase, and children must not inherit it
    delete process.env[PASSPHRASE_ENV];
    // Nor the AWS credentials, when bundles were opened with them: on a trusted host they
    // release the data key to whoever holds them
    if (args.bundle !== undefined && args.bundle.length > 0) {
      for (const name of AWS_CREDENTIAL_ENV) delete process.env[name];
    }
    if (config.store.type === "memory" && !args["dangerously-insecure"]) {
      throw new Error(
        "Store type memory loses slashing protection at every restart. Tests only: pass --dangerously-insecure"
      );
    }
    if (args.bundle === undefined || args.bundle.length === 0) {
      logger.warn("Plaintext mode: keys and settings are read from local files, the host is trusted");
    }
    return runNode({launch, config, logger});
  },
});

export const start = createStartCommand();

/**
 * `--tee <name>` other than `none`: this process is the forwarder (05). It exits when the signer
 * does, with the same success or failure (06 Lifecycle).
 */
async function runForwarder(args: StartArgs, tee: Tee, logger: Logger): Promise<Forwarder> {
  const plaintextArgs = [...PAYLOAD_ARG_NAMES, "dataDir" as const].filter((name) => args[name] !== undefined);
  if (plaintextArgs.length > 0) {
    throw new Error(
      `--tee ${args.tee} takes its settings from --bundle, not ${plaintextArgs.map((n) => `--${n}`).join(", ")}`
    );
  }
  if (args["dangerously-insecure"]) throw new Error("--dangerously-insecure requires --tee none");
  if (args.tee !== "nitro" && args["nitro.eif"] !== undefined) throw new Error("--nitro.eif requires --tee nitro");

  let forwarder: Forwarder | undefined;
  let stopRequested = false;
  const launching = new AbortController();
  const stop = (running: Forwarder): void => {
    // `exited` ends the process on success. A stop that fails leaves the signer's state unknown.
    running.stop().catch((e: Error) => {
      logger.error("Stopping the signer failed", {}, e);
      process.exit(1);
    });
  };
  const onSignal = (signal: string): void => {
    if (stopRequested) return;
    stopRequested = true;
    logger.info("Received signal", {signal});
    // During launch: give up at once. A signer that never comes up would otherwise hold the
    // process until the start timeout; `Forwarder.start` stops what it has launched.
    if (forwarder === undefined) launching.abort(new Error(`Stopped by ${signal} during launch`));
    else stop(forwarder);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  forwarder = await startForwarder(args, tee, logger, launching.signal);
  // The forwarder never needs it
  delete process.env[PASSPHRASE_ENV];
  void forwarder.exited.then((code) => process.exit(code));
  // The signal came after the launch could still be abandoned
  if (stopRequested) stop(forwarder);
  return forwarder;
}

export function launchConfigFromArgs(args: StartArgs): LaunchConfig {
  return {
    tee: args.tee,
    api: {host: args.host, port: args.port},
    metrics: {enabled: args.metrics, host: args["metrics.address"], port: args["metrics.port"]},
    history: {enabled: args.history, retentionDays: args["history.retention"]},
    dangerouslyInsecure: args["dangerously-insecure"],
  };
}

/** Boot step 2 (06): bundles, or plaintext mode's flags and files. Never both. */
export async function signerConfigFromArgs(args: StartArgs): Promise<SignerConfig> {
  const plaintextArgs = [...PAYLOAD_ARG_NAMES, "dataDir" as const].filter((name) => args[name] !== undefined);

  if (args.bundle !== undefined && args.bundle.length > 0) {
    if (plaintextArgs.length > 0) {
      throw new Error(`--bundle cannot be combined with ${plaintextArgs.map((name) => `--${name}`).join(", ")}`);
    }
    // A bundle wrapped by AWS KMS is opened with credentials from the environment, read here
    // and handed over: the AWS library is never left to find credentials by itself
    const platform = new NonePlatform();
    return loadBundles({
      uris: args.bundle,
      tee: args.tee,
      hostTrusted: platform.hostTrusted,
      context: {platform, credentials: awsCredentialsFromEnv()},
    });
  }

  // Plaintext mode trusts the host and its disk
  if (args.tee !== "none") throw new Error(`--tee ${args.tee} requires --bundle`);
  if (args.importKeystores === undefined && args.keystoresDir === undefined) {
    throw new Error("--bundle, --importKeystores or --keystoresDir is required");
  }
  if (args.dataDir === undefined) throw new Error("--dataDir is required without --bundle");
  return mergePayloads([{...payloadFromArgs(args, "mainnet"), store: {type: "file", dir: args.dataDir}}]);
}
