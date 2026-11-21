import {LogLevel, LogLevels} from "@lodestar/logger";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {PASSPHRASE_ENV, loadBundles, mergePayloads} from "../../bundle/index.js";
import {SignerConfig} from "../../bundle/types.js";
import {createLogger} from "../../logger.js";
import {LaunchConfig, SignerNode} from "../../node/signerNode.js";
import {PAYLOAD_ARG_NAMES, PayloadArgs, payloadFromArgs, payloadOptions} from "../payloadArgs.js";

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
};

const startOptions: CliCommandOptions<StartArgs> = {
  ...payloadOptions,
  tee: {
    description: "Trusted execution environment the signer runs in",
    type: "string",
    choices: ["none"],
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
};

export const start: CliCommand<StartArgs, Record<never, never>, SignerNode> = {
  command: "start",
  describe: "Run the remote signer",
  examples: [
    {
      command: "start --importKeystores ./keystores --importKeystoresPassword ./password.txt --dataDir ./data",
      description: "Plaintext mode on mainnet, API on http://127.0.0.1:9000",
    },
    {command: "start --bundle ./bundle.json", description: "Keys and settings from an encrypted bundle"},
  ],
  options: startOptions,
  handler: async (args) => {
    const logger = createLogger({level: args.logLevel as LogLevel});
    const launch = launchConfigFromArgs(args);
    const config = await signerConfigFromArgs(args);
    // The bundles are open: nothing later needs the passphrase, and children must not inherit it
    delete process.env[PASSPHRASE_ENV];
    if (config.store.type === "memory" && !args["dangerously-insecure"]) {
      throw new Error(
        "Store type memory loses slashing protection at every restart. Tests only: pass --dangerously-insecure"
      );
    }
    if (args.bundle === undefined || args.bundle.length === 0) {
      logger.warn("Plaintext mode: keys and settings are read from local files, the host is trusted");
    }
    // Signal handlers go in before boot: the signer logs "ready" inside `init`, and a supervisor
    // may stop it the instant it sees that line. A signal with no handler kills the process with
    // no shutdown: history not flushed, the data directory still claimed.
    let node: SignerNode | undefined;
    let stopRequested: string | null = null;
    // 06 Lifecycle: no in-process restart; a supervisor restarts the process
    const stop = (running: SignerNode): void => {
      running.close().then(
        () => process.exit(0),
        (e: Error) => {
          logger.error("Shutdown failed", {}, e);
          process.exit(1);
        }
      );
    };
    const onSignal = (signal: string): void => {
      if (stopRequested !== null) return;
      stopRequested = signal;
      logger.info("Received signal", {signal});
      // During boot: finish booting, then stop. Nothing is half-written that way.
      if (node !== undefined) stop(node);
    };
    process.on("SIGINT", () => onSignal("SIGINT"));
    process.on("SIGTERM", () => onSignal("SIGTERM"));

    node = await SignerNode.init({
      launch,
      config,
      logger,
      // The node has already stopped itself; a supervisor must not see a clean exit
      onFatal: () => process.exit(1),
    });
    if (stopRequested !== null) stop(node);
    return node;
  },
};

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
    return loadBundles({uris: args.bundle, tee: args.tee});
  }

  // Plaintext mode trusts the host and its disk
  if (args.tee !== "none") throw new Error(`--tee ${args.tee} requires --bundle`);
  if (args.importKeystores === undefined && args.keystoresDir === undefined) {
    throw new Error("--bundle, --importKeystores or --keystoresDir is required");
  }
  if (args.dataDir === undefined) throw new Error("--dataDir is required without --bundle");
  return mergePayloads([{...payloadFromArgs(args, "mainnet"), store: {type: "file", dir: args.dataDir}}]);
}
