import type {PlatformLaunch} from "../capabilities/launch.js";
import type {PlatformLifecycle} from "../capabilities/lifecycle.js";
import type {PlatformNetwork} from "../capabilities/network.js";
import {notImplemented} from "../errors.js";
import type {Channel} from "./channel.js";

// Inside the TEE: capability implementations that are clients of a host service. Written once,
// shared by every platform that bridges that capability.

export function bridgedNetwork(_channel: Channel): PlatformNetwork {
  throw notImplemented("bridged network");
}

export function bridgedLaunch(_channel: Channel): PlatformLaunch {
  throw notImplemented("bridged launch");
}

export function bridgedLifecycle(_channel: Channel): PlatformLifecycle {
  throw notImplemented("bridged lifecycle");
}
