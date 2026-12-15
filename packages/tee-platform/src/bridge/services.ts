import {notImplemented} from "../errors.js";
import type {Channel} from "./channel.js";
import type {HostServiceKind} from "./protocol.js";

/** Outside the TEE: one thing the host serves over the channel. None of them is trusted. */
export interface HostService {
  kind: HostServiceKind;
  serve(channel: Channel): Promise<{close(): Promise<void>}>;
}

/** Delivers the unmeasured launch config, including secret envelopes. */
export function launchConfigService(_config: Uint8Array): HostService {
  throw notImplemented("launch-config host service");
}

/** Logs in, stop out, liveness. */
export function lifecycleService(): HostService {
  throw notImplemented("lifecycle host service");
}

/** TCP and UDP proxy for a TEE with no network. */
export function networkService(): HostService {
  throw notImplemented("network host service");
}

/** Certificate cache (SEV-SNP) and quote service (TDX). */
export function evidenceHelperService(): HostService {
  throw notImplemented("evidence-helper host service");
}
