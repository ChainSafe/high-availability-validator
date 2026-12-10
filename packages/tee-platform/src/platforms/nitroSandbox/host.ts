import {notImplemented} from "../../errors.js";
import type {PlatformHost, PlatformHostOptions} from "../../host.js";

/** Outside half of `nitro-sandbox`: launcher, channel and host services. Untrusted. */
export async function createNitroSandboxHost(_opts: PlatformHostOptions): Promise<PlatformHost> {
  throw notImplemented("nitro-sandbox host");
}
