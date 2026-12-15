import {notImplemented} from "../../errors.js";
import type {PlatformHost, PlatformHostOptions} from "../../host.js";

/** Outside half of `nitro-enclave`: launcher, channel and host services. Untrusted. */
export async function createNitroEnclaveHost(_opts: PlatformHostOptions): Promise<PlatformHost> {
  throw notImplemented("nitro-enclave host");
}
