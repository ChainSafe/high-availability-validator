import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * AWS Nitro Sandboxes. Network native; `launch`, `lifecycle` bridged; attestation native (NSM). Default keys: aws-kms.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createNitroSandboxPlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("nitro-sandbox platform");
}
