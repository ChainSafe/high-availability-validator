import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * Plain process, no TEE. Everything native; `attestation.attest` throws. Trust: operator-run host.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createNonePlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("none platform");
}
