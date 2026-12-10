import type {PlatformClock} from "../capabilities/clock.js";
import type {PlatformEntropy} from "../capabilities/entropy.js";
import type {PlatformLaunch} from "../capabilities/launch.js";
import type {PlatformLifecycle} from "../capabilities/lifecycle.js";
import type {PlatformNetwork} from "../capabilities/network.js";
import type {Trust} from "../capabilities/trust.js";
import {notImplemented} from "../errors.js";

// Capability implementations that are direct OS calls. Written once, shared by every platform
// where the capability is native. The platform states the trust; the mechanism is the same.

/** `node:net` and `node:dgram`. */
export function nativeNetwork(): PlatformNetwork {
  throw notImplemented("native network");
}

/** Environment or argv. */
export function nativeLaunch(): PlatformLaunch {
  throw notImplemented("native launch");
}

/** Stdio and signals. */
export function nativeLifecycle(): PlatformLifecycle {
  throw notImplemented("native lifecycle");
}

/** The OS monotonic counter. */
export function nativeClock(_trust: Trust, _maxDriftPpm?: number): PlatformClock {
  throw notImplemented("native clock");
}

/** The OS CSPRNG. */
export function nativeEntropy(_trust: Trust): PlatformEntropy {
  throw notImplemented("native entropy");
}
