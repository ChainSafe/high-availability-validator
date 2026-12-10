import type {Channel} from "./bridge/channel.js";
import type {HostService} from "./bridge/services.js";
import type {PlatformName} from "./platform.js";
import {createNitroEnclaveHost} from "./platforms/nitroEnclave/host.js";
import {createNitroSandboxHost} from "./platforms/nitroSandbox/host.js";
import {createSevSnpHost} from "./platforms/sevSnp/host.js";
import {createTdxHost} from "./platforms/tdx/host.js";

export interface LaunchSpec {
  /** Image reference in the platform's own form (EIF path, disk image, kernel + initrd). */
  image: string;
  /** Unmeasured launch config, served to the inside as `platform.launch.config()`. */
  config: Uint8Array;
  /** Launch parameters the platform folds into its measurement, where it can. */
  measured?: Record<string, string>;
  cpuCount?: number;
  memoryMib?: number;
  /** Debug launch. Changes the attested identity on every platform; never for production. */
  debug?: boolean;
}

export interface TeeInstance {
  id: string;
  exited: Promise<{code: number | null}>;
}

/** Start the TEE with its measured arguments, watch it, stop it. */
export interface Launcher {
  start(spec: LaunchSpec): Promise<TeeInstance>;
  stop(instance: TeeInstance): Promise<void>;
}

/**
 * Outside the TEE, untrusted. Exists only where we start the TEE ourselves; managed platforms
 * (azure-aci, gcp-confidential-space) have none. Three separable jobs: launching, bridging what
 * the TEE lacks, helping with evidence.
 */
export interface PlatformHost {
  name: PlatformName;
  launcher: Launcher;
  /** The channel to the TEE, where one exists. */
  channel?: Channel;
  /** What this host serves over the channel. */
  services: readonly HostService[];
  close(): Promise<void>;
}

export interface PlatformHostOptions {
  name: PlatformName;
}

export async function createPlatformHost(opts: PlatformHostOptions): Promise<PlatformHost> {
  switch (opts.name) {
    case "nitro-enclave":
      return createNitroEnclaveHost(opts);
    case "nitro-sandbox":
      return createNitroSandboxHost(opts);
    case "sev-snp":
      return createSevSnpHost(opts);
    case "tdx":
      return createTdxHost(opts);
    case "none":
    case "azure-aci":
    case "gcp-confidential-space":
      throw new Error(`Platform ${opts.name} has no host half`);
  }
}
