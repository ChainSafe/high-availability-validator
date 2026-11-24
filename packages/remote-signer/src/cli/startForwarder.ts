import {Logger} from "@lodestar/utils";
import {FileSecretSource, bundleUriToPath} from "../bundle/secretSource.js";
import {Forwarder} from "../forwarder/forwarder.js";
import {EnclaveLaunchConfig} from "../forwarder/protocol.js";
import {Tee, TeeLaunchArgs} from "./tee.js";

export interface ForwarderArgs extends TeeLaunchArgs {
  tee: string;
  bundle?: string[];
  host: string;
  "metrics.address": string;
  logLevel: string;
  history: boolean;
  "history.retention": number;
}

/**
 * `start --tee <name>` (05, 06): this process is the forwarder; the signer runs in the enclave
 * it launches. Nothing here handles a secret.
 */
export async function startForwarder(
  args: ForwarderArgs,
  tee: Tee,
  logger: Logger,
  signal?: AbortSignal
): Promise<Forwarder> {
  const bundles = args.bundle ?? [];
  // The probe image is not a signer and opens no bundle (05a "Hardware probe")
  if (args.probe === true && bundles.length > 0) throw new Error("--probe takes no --bundle");
  if (args.probe !== true && bundles.length === 0) throw new Error(`--tee ${args.tee} requires --bundle`);
  // Ports map 1:1 onto the signer's side of the channel, where both listeners share one namespace
  if (args.metrics && args["metrics.port"] === args.port) throw new Error("--port and --metrics.port must differ");

  // The signer has no disk: local bundles travel in the launch config. They are ciphertext.
  const files: EnclaveLaunchConfig["files"] = [];
  const fileSource = new FileSecretSource();
  for (const uri of bundles) {
    if (!isLocal(uri)) continue;
    files.push({uri, bytes: Buffer.from(await fileSource.fetch(uri)).toString("base64")});
  }

  const launch: EnclaveLaunchConfig = {
    tee: args.tee,
    bundleUris: bundles,
    files,
    api: {port: args.port},
    metrics: {enabled: args.metrics, port: args["metrics.port"]},
    logLevel: args.logLevel,
    history: {enabled: args.history, retentionDays: args["history.retention"]},
  };

  const {channel, launcher, credentials, cleanup = () => {}} = await tee.launch(args, logger);
  if (credentials !== undefined) launch.credentials = credentials;

  try {
    const forwarder = await Forwarder.start({
      channel,
      launcher,
      launch,
      api: {host: args.host, port: args.port},
      metrics: {enabled: args.metrics, host: args["metrics.address"], port: args["metrics.port"]},
      logger,
      signal,
    });
    void forwarder.exited.finally(cleanup);
    return forwarder;
  } catch (e) {
    cleanup();
    throw e;
  }
}

function isLocal(uri: string): boolean {
  try {
    bundleUriToPath(uri);
    return true;
  } catch {
    return false;
  }
}
