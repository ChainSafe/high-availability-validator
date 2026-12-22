import {BeaconNodeHealth} from "../beacon/index.js";

export interface HealthStatus {
  /** Able to perform duties now: signer ready, at least one beacon node ready, keys loaded */
  ready: boolean;
  signerReady: boolean;
  keyCount: number;
  beaconNodes: BeaconNodeHealth[];
}

export interface HealthServerOptions {
  address: string;
  port: number;
  getStatus: () => HealthStatus;
}

/**
 * Liveness and readiness probes for orchestrators and load balancers.
 *
 * Not implemented: see #40
 */
export class HealthServer {
  constructor(readonly opts: HealthServerOptions) {}

  async listen(): Promise<void> {
    throw new Error("HealthServer.listen is not implemented: see #40");
  }

  async close(): Promise<void> {}
}
