import type {Duplex} from "node:stream";
import {LogLevel} from "@lodestar/logger";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {PASSPHRASE_ENV, loadBundles} from "../../bundle/index.js";
import {selectSecretSource} from "../../bundle/secretSource.js";
import {LaunchFilesSource, parseEnclaveLaunchConfig} from "../../forwarder/launchConfig.js";
import {CONFIG_PORT, LOG_PORT, MAX_LAUNCH_CONFIG_BYTES, readFrame} from "../../forwarder/protocol.js";
import {createLogger} from "../../logger.js";
import {SignerNode} from "../../node/signerNode.js";
import {ForwardedPlatform} from "../../platform/forwarded.js";
import {createMockPlatform} from "../../platform/mock.js";
import {createNitroPlatform, loadNativeNitro} from "../../platform/nitro.js";
import {runNode} from "../runNode.js";

export type EnclaveArgs = {
  tee: string;
  "mock.dir"?: string;
};

const enclaveOptions: CliCommandOptions<EnclaveArgs> = {
  tee: {
    description: "Platform this process runs on",
    type: "string",
    choices: ["nitro", "mock"],
    default: "nitro",
  },
  "mock.dir": {
    description: "--tee mock: directory of the forwarder's unix sockets",
    type: "string",
  },
};

/** The forwarder is on the same machine: it answers at once or not at all */
const LAUNCH_CONFIG_TIMEOUT_MS = 30_000;
const LOG_FLUSH_TIMEOUT_MS = 2_000;

/**
 * Entry point of a signer started by a forwarder (05): the command of the enclave image, and
 * the child process of `--tee mock`. It takes no settings from its command line or environment
 * on Nitro: both are part of the measured image. Everything per deployment arrives as the
 * launch config (untrusted) or inside a bundle (authenticated).
 */
export const enclave: CliCommand<EnclaveArgs, Record<never, never>, SignerNode> = {
  command: "enclave",
  // Hidden: `registerCommandToYargs` passes this on, and yargs hides a command described as false
  describe: false as unknown as string,
  options: enclaveOptions,
  handler: async (args) => {
    const platform = await createForwardedPlatform(args);
    const log = await platform.channel.connect(LOG_PORT);
    const restoreOutput = redirectOutput(log);
    let node: SignerNode | undefined;
    let finishing = false;
    const flushLog = (): Promise<void> => {
      finishing = true;
      restoreOutput();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, LOG_FLUSH_TIMEOUT_MS);
        log.end(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    };

    // The forwarder is this signer's only path to anything. Without it nobody can reach the
    // signer, and a new forwarder starts a new signer: stop, so the store is free for that one.
    const onForwarderGone = (): void => {
      if (finishing) return;
      finishing = true;
      restoreOutput();
      const exit = (): void => process.exit(1);
      if (node === undefined) exit();
      else node.close().then(exit, exit);
    };
    // The forwarder never writes here. Reading is what makes its hang-up visible.
    log.resume();
    log.once("end", onForwarderGone);
    log.once("close", onForwarderGone);

    try {
      const config = await platform.channel.connect(CONFIG_PORT);
      let launch: ReturnType<typeof parseEnclaveLaunchConfig>;
      try {
        launch = parseEnclaveLaunchConfig(await readFrame(config, MAX_LAUNCH_CONFIG_BYTES, LAUNCH_CONFIG_TIMEOUT_MS));
      } finally {
        config.destroy();
      }
      // The platform is what this process was built or started as, never what the forwarder says
      if (launch.tee !== args.tee) throw new Error(`Launch config is for --tee ${launch.tee}, this is ${args.tee}`);

      const logger = createLogger({level: launch.logLevel as LogLevel});
      const files = new LaunchFilesSource(launch.files);
      const signerConfig = await loadBundles({
        uris: launch.bundleUris,
        tee: args.tee,
        // No disk of the signer's own: a local bundle is one the forwarder sent along
        secretSource: (uri) => (files.has(uri) ? files : selectRemoteSource(uri)),
      });
      // The bundles are open: nothing later needs the passphrase (mock only)
      delete process.env[PASSPHRASE_ENV];
      if (signerConfig.store.type === "memory" && args.tee !== "mock") {
        throw new Error("Store type memory loses slashing protection at every restart. Tests only");
      }

      node = await runNode({
        launch: {
          tee: args.tee,
          // The forwarder owns the addresses clients connect to
          api: {host: "", port: launch.api.port},
          metrics: {enabled: launch.metrics.enabled, host: "", port: launch.metrics.port},
          history: launch.history,
          dangerouslyInsecure: false,
        },
        config: signerConfig,
        logger,
        platform,
        exit: (code) => void flushLog().then(() => process.exit(code)),
      });
      return node;
    } catch (e) {
      // The caller prints the error and exits: that must reach the forwarder's log first
      console.error(` ✖ ${(e as Error).message}`);
      await flushLog();
      throw e;
    }
  },
};

async function createForwardedPlatform(args: EnclaveArgs): Promise<ForwardedPlatform> {
  if (args.tee === "mock") {
    if (args["mock.dir"] === undefined) throw new Error("--tee mock requires --mock.dir");
    return createMockPlatform(args["mock.dir"]);
  }
  if (args["mock.dir"] !== undefined) throw new Error("--mock.dir requires --tee mock");
  return createNitroPlatform(await loadNativeNitro());
}

function selectRemoteSource(uri: string): ReturnType<typeof selectSecretSource> {
  if (uri.startsWith("file://") || !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(uri)) {
    throw new Error(`The forwarder sent no bytes for bundle ${uri}`);
  }
  return selectSecretSource(uri);
}

/**
 * Send everything this process prints to the forwarder (05 "Logs"): inside an enclave nothing
 * else reads stdout. Returns a function that undoes it.
 */
function redirectOutput(log: Duplex): () => void {
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  // A lost log stream must not take the signer down
  log.on("error", () => {});
  const redirected = (original: typeof process.stdout.write, stream: NodeJS.WriteStream) =>
    function write(this: unknown, ...args: Parameters<typeof process.stdout.write>): boolean {
      if (!log.writable) return original.apply(stream, args);
      return (log.write as (...a: unknown[]) => boolean)(...args);
    } as typeof process.stdout.write;
  process.stdout.write = redirected(stdoutWrite, process.stdout);
  process.stderr.write = redirected(stderrWrite, process.stderr);
  return () => {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  };
}
