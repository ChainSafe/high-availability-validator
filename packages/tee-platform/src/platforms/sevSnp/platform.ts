import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * Bare metal AMD SEV-SNP guest under QEMU/KVM. Network native; `launch`, `lifecycle` bridged; optional evidence helper (certificate cache). Default keys: broker.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createSevSnpPlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("sev-snp platform");
}
