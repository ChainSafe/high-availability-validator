import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * AWS Nitro Enclaves. No network inside: `network`, `launch`, `lifecycle` bridged over vsock; attestation native (NSM). Default keys: aws-kms.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createNitroEnclavePlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("nitro-enclave platform");
}
