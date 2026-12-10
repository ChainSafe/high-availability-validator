import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * Azure confidential containers on ACI (SEV-SNP). Everything native; no host half. Default keys: azure-skr.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createAzureAciPlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("azure-aci platform");
}
