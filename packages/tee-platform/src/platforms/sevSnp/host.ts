import {notImplemented} from "../../errors.js";
import type {PlatformHost, PlatformHostOptions} from "../../host.js";

/** Outside half of `sev-snp`: launcher, channel and host services. Untrusted. */
export async function createSevSnpHost(_opts: PlatformHostOptions): Promise<PlatformHost> {
  throw notImplemented("sev-snp host");
}
