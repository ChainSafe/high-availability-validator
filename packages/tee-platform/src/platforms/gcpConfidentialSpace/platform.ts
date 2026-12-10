import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * GCP Confidential Space (TDX). Everything native; evidence from the launcher socket; no host half. Default keys: gcp-kms.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createGcpConfidentialSpacePlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("gcp-confidential-space platform");
}
