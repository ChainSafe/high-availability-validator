import {Channel} from "../forwarder/channel.js";
import {Launcher, NitroLauncher} from "../forwarder/launcher.js";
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
}

export interface TeeLaunch {
  /** The forwarder's end of the channel to the signer */
  channel: Channel;
  /** Starts the signer and watches it */
  launcher: Launcher;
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
  launch(args: TeeLaunchArgs): Promise<TeeLaunch>;
  /** In the signer: its platform */
  createPlatform(): Promise<ForwardedPlatform>;
}

/** AWS Nitro Enclaves (05a) */
export const nitroTee: Tee = {
  name: "nitro",
  launch: async (args) => {
    const eifPath = args["nitro.eif"];
    if (eifPath === undefined) throw new Error("--tee nitro requires --nitro.eif");
    // A vsock port is a real port on both sides: there is no "any free port"
    if (args.port === 0 || (args.metrics && args["metrics.port"] === 0)) {
      throw new Error("--tee nitro requires explicit ports");
    }
    return {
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
