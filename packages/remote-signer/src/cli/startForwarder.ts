import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Logger} from "@lodestar/utils";
import {FileSecretSource, bundleUriToPath} from "../bundle/secretSource.js";
import {Channel, UnixChannel} from "../forwarder/channel.js";
import {Forwarder} from "../forwarder/forwarder.js";
import {ChildProcessLauncher, Launcher, NitroLauncher} from "../forwarder/launcher.js";
import {EnclaveLaunchConfig} from "../forwarder/protocol.js";
import {createNitroForwarderChannel, loadNativeNitro} from "../platform/nitro.js";

export interface ForwarderArgs {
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
  "nitro.eif"?: string;
  "nitro.cid": number;
  "nitro.memory": number;
  "nitro.cpus": number;
  "forward.allow"?: string[];
  probe?: boolean;
}

/** The executable, to start `remote-signer enclave` as a child process (`--tee mock`) */
const BIN = path.resolve(import.meta.dirname, "../../bin/remote-signer.js");
/** `host:port` (TCP) or `host:port/udp`. Host `*`: every host on that port. */
const ALLOWED_DESTINATION = /^(\*|[A-Za-z0-9._:-]{1,253}):[1-9][0-9]{0,4}(\/udp)?$/;

/**
 * `start --tee mock | nitro` (05, 06): this process is the forwarder; the signer runs in the
 * child process or enclave it launches. Nothing here handles a secret.
 */
export async function startForwarder(args: ForwarderArgs, logger: Logger, signal?: AbortSignal): Promise<Forwarder> {
  const bundles = args.bundle ?? [];
  // The probe image is not a signer and opens no bundle (05a "Hardware probe")
  if (args.probe === true && bundles.length > 0) throw new Error("--probe takes no --bundle");
  if (args.probe !== true && bundles.length === 0) throw new Error(`--tee ${args.tee} requires --bundle`);
  // Ports map 1:1 onto the signer's side of the channel, where both listeners share one namespace
  if (args.metrics && args["metrics.port"] === args.port) throw new Error("--port and --metrics.port must differ");
  // Without the flag the signer reaches what it asks for: its destinations are part of the
  // attested image and the bundle, and this process is the side that is not trusted (05)
  const destinations = args["forward.allow"];
  const allow = destinations === undefined ? null : new Set<string>();
  for (const destination of destinations ?? []) {
    // The pattern admits five digits: the port itself is checked too
    const port = Number(/:([0-9]+)(\/udp)?$/.exec(destination)?.[1]);
    if (!ALLOWED_DESTINATION.test(destination) || port > 65535)
      throw new Error(`--forward.allow must be host:port or host:port/udp, port 1 to 65535: ${destination}`);
    allow?.add(destination);
  }
  if (allow !== null) logger.info("Outbound destinations are restricted", {allow: [...allow].join(" ")});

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

  let channel: Channel;
  let launcher: Launcher;
  let cleanup = (): void => {};
  if (args.tee === "mock") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-mock-"));
    cleanup = () => fs.rmSync(dir, {recursive: true, force: true});
    channel = new UnixChannel(dir, "forwarder");
    const command = args.probe === true ? "enclave-probe" : "enclave";
    launcher = new ChildProcessLauncher(process.execPath, [BIN, command, "--tee", "mock", "--mock.dir", dir]);
  } else {
    const eifPath = args["nitro.eif"];
    if (eifPath === undefined) throw new Error("--tee nitro requires --nitro.eif");
    // A vsock port is a real port on both sides: there is no "any free port"
    if (args.port === 0 || (args.metrics && args["metrics.port"] === 0)) {
      throw new Error("--tee nitro requires explicit ports");
    }
    channel = createNitroForwarderChannel(await loadNativeNitro(), args["nitro.cid"]);
    launcher = new NitroLauncher({
      eifPath,
      cid: args["nitro.cid"],
      memoryMib: args["nitro.memory"],
      cpuCount: args["nitro.cpus"],
    });
  }

  try {
    const forwarder = await Forwarder.start({
      channel,
      launcher,
      launch,
      api: {host: args.host, port: args.port},
      metrics: {enabled: args.metrics, host: args["metrics.address"], port: args["metrics.port"]},
      allow,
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
