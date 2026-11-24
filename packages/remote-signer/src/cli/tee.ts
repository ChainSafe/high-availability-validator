import {Logger} from "@lodestar/utils";
import {Channel} from "../forwarder/channel.js";
import {fetchInstanceRoleCredentials} from "../forwarder/imds.js";
import {Launcher, NitroLauncher} from "../forwarder/launcher.js";
import {EnclaveLaunchConfig} from "../forwarder/protocol.js";
import {ForwardedPlatform} from "../platform/forwarded.js";
import {createNitroForwarderChannel, createNitroPlatform, loadNativeNitro} from "../platform/nitro.js";

/** The options of `start` a TEE reads to launch its signer */
export interface TeeLaunchArgs {
  port: number;
  metrics: boolean;
  "metrics.port": number;
  "nitro.eif"?: string;
  "nitro.cid": number;
  "nitro.memory": number;
  "nitro.cpus": number;
  /** The image to launch is the hardware probe, not a signer */
  probe?: boolean;
  "nitro.credentials": string;
}

export interface TeeLaunch {
  /** The forwarder's end of the channel to the signer */
  channel: Channel;
  /** Starts the signer and watches it */
  launcher: Launcher;
  /** Cloud API credentials for the signer, sent in the launch config (05a). Not secret from the operator. */
  credentials?: EnclaveLaunchConfig["credentials"];
  /** Called once the forwarder is done with the channel */
  cleanup?: () => void;
}

/**
 * One platform that runs the signer behind a forwarder (05): what `start --tee <name>` does on
 * the outside and `enclave --tee <name>` on the inside.
 */
export interface Tee {
  name: string;
  /** In the forwarder: how to reach the signer and how to start it */
  launch(args: TeeLaunchArgs, logger: Logger): Promise<TeeLaunch>;
  /** In the signer: its platform */
  createPlatform(): Promise<ForwardedPlatform>;
}

/** AWS Nitro Enclaves (05a) */
export const nitroTee: Tee = {
  name: "nitro",
  launch: async (args, logger) => {
    const eifPath = args["nitro.eif"];
    if (eifPath === undefined) throw new Error("--tee nitro requires --nitro.eif");
    // A vsock port is a real port on both sides: there is no "any free port"
    if (args.port === 0 || (args.metrics && args["metrics.port"] === 0)) {
      throw new Error("--tee nitro requires explicit ports");
    }
    let credentials: TeeLaunch["credentials"];
    // The probe calls no cloud API: it must also start on an instance that has no role
    if (args["nitro.credentials"] === "imds" && args.probe !== true) {
      // KMS and the bundle source are called at boot only, so one read is enough (05a)
      const {role, expiration, ...fetched} = await fetchInstanceRoleCredentials();
      credentials = fetched;
      logger.info("Read the instance role credentials for the signer", {role, expiration});
    }
    return {
      credentials,
      channel: createNitroForwarderChannel(await loadNativeNitro(), args["nitro.cid"]),
      launcher: new NitroLauncher({
        eifPath,
        cid: args["nitro.cid"],
        memoryMib: args["nitro.memory"],
        cpuCount: args["nitro.cpus"],
      }),
    };
  },
  createPlatform: async () => createNitroPlatform(await loadNativeNitro()),
};

/** The TEEs of the executable */
export const TEES: readonly Tee[] = [nitroTee];

export function findTee(tees: readonly Tee[], name: string): Tee {
  const tee = tees.find((candidate) => candidate.name === name);
  if (tee === undefined) throw new Error(`--tee ${name} is not supported`);
  return tee;
}
