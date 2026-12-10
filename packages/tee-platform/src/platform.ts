import type {PlatformAttestation} from "./capabilities/attestation.js";
import type {PlatformClock} from "./capabilities/clock.js";
import type {PlatformEntropy} from "./capabilities/entropy.js";
import type {PlatformLaunch} from "./capabilities/launch.js";
import type {PlatformLifecycle} from "./capabilities/lifecycle.js";
import type {PlatformNetwork} from "./capabilities/network.js";
import {createAzureAciPlatform} from "./platforms/azureAci/platform.js";
import {createGcpConfidentialSpacePlatform} from "./platforms/gcpConfidentialSpace/platform.js";
import {createNitroEnclavePlatform} from "./platforms/nitroEnclave/platform.js";
import {createNitroSandboxPlatform} from "./platforms/nitroSandbox/platform.js";
import {createNonePlatform} from "./platforms/none/platform.js";
import {createSevSnpPlatform} from "./platforms/sevSnp/platform.js";
import {createTdxPlatform} from "./platforms/tdx/platform.js";
import type {PlatformKeyService, PlatformKeyServiceName} from "./secrets/key.js";
import type {PlatformSecret, SecretSpec} from "./secrets/secret.js";

export const PLATFORM_NAMES = [
  "none",
  "nitro-enclave",
  "nitro-sandbox",
  "azure-aci",
  "gcp-confidential-space",
  "sev-snp",
  "tdx",
] as const;

export type PlatformName = (typeof PLATFORM_NAMES)[number];

/**
 * Inside the TEE. The only way the application reaches the outside world. Each capability is
 * native (direct OS call) or bridged (client of a host service); a platform is a choice per
 * capability, and the application cannot tell which.
 */
export interface Platform {
  name: PlatformName;
  network: PlatformNetwork;
  attestation: PlatformAttestation;
  clock: PlatformClock;
  entropy: PlatformEntropy;
  launch: PlatformLaunch;
  lifecycle: PlatformLifecycle;
  /** The release service this platform was composed with. */
  keys: PlatformKeyService;
  /** An encrypted secret of type `T`, opened with the key its envelope names. */
  secret<T>(spec: SecretSpec<T>): PlatformSecret<T>;
  close(): Promise<void>;
}

export interface PlatformOptions {
  name: PlatformName;
  /** Default: the platform's own (see each platform). Must accept the platform's evidence. */
  keyService?: PlatformKeyServiceName;
}

export async function createPlatform(opts: PlatformOptions): Promise<Platform> {
  switch (opts.name) {
    case "none":
      return createNonePlatform(opts);
    case "nitro-enclave":
      return createNitroEnclavePlatform(opts);
    case "nitro-sandbox":
      return createNitroSandboxPlatform(opts);
    case "azure-aci":
      return createAzureAciPlatform(opts);
    case "gcp-confidential-space":
      return createGcpConfidentialSpacePlatform(opts);
    case "sev-snp":
      return createSevSnpPlatform(opts);
    case "tdx":
      return createTdxPlatform(opts);
  }
}
