import {notImplemented} from "../../errors.js";
import type {PlatformHost, PlatformHostOptions} from "../../host.js";

/** Outside half of `tdx`: launcher, channel and host services. Untrusted. */
export async function createTdxHost(_opts: PlatformHostOptions): Promise<PlatformHost> {
  throw notImplemented("tdx host");
}
