import {ApiClient} from "@lodestar/api";
import {Logger} from "@lodestar/utils";

export interface BeaconNodeOptions {
  url: string;
  /** Per node, so one slow node cannot hold a duty past its deadline */
  timeoutMs?: number;
  bearerToken?: string;
}

export interface BeaconNodePoolOptions {
  nodes: BeaconNodeOptions[];
  logger: Logger;
  signal: AbortSignal;
}

export enum BeaconNodeStatus {
  ready = "ready",
  syncing = "syncing",
  optimistic = "optimistic",
  offline = "offline",
}

export interface BeaconNodeHealth {
  url: string;
  status: BeaconNodeStatus;
  headSlot: number | null;
}

/**
 * Every beacon node the validator talks to, treated as a redundant set instead of a primary with
 * cold fallbacks. Reads fan out, publishes go to every ready node, head events come from all of them.
 *
 * Not implemented: see #30
 */
export class BeaconNodePool {
  private constructor(readonly opts: BeaconNodePoolOptions) {}

  static async init(opts: BeaconNodePoolOptions): Promise<BeaconNodePool> {
    return new BeaconNodePool(opts);
  }

  /**
   * The client the duty services are constructed with. They take a plain `ApiClient` today, so the
   * pool can be introduced without touching them.
   */
  get api(): ApiClient {
    throw new Error("BeaconNodePool.api is not implemented: see #30");
  }

  /** One entry per configured node, probed directly and never through a fallback */
  health(): BeaconNodeHealth[] {
    throw new Error("BeaconNodePool.health is not implemented: see #30");
  }
}
