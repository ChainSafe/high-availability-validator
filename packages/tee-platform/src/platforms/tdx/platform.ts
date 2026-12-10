import {notImplemented} from "../../errors.js";
import type {Platform, PlatformOptions} from "../../platform.js";

/**
 * Bare metal Intel TDX guest under QEMU/KVM. Network native; `launch`, `lifecycle` bridged; evidence helper required (host quote service). Default keys: broker.
 * Inside the TEE. See specs/research/tee-platform-boundary.md.
 */
export async function createTdxPlatform(_opts: PlatformOptions): Promise<Platform> {
  throw notImplemented("tdx platform");
}
